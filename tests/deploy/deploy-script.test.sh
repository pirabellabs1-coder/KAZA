#!/usr/bin/env bash
# Tests du script de déploiement avec un faux CLI AWS (aucun appel réel).
# Lancement : bash tests/deploy/deploy-script.test.sh
set -u
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WORK="$(mktemp -d)"
mkdir -p "$WORK/bin"
cp "$ROOT/tests/deploy/mock-aws.sh" "$WORK/bin/aws"; chmod +x "$WORK/bin/aws"
PASS=0; FAIL=0
ok() { if [ "$1" = 0 ]; then echo "OK  $2"; PASS=$((PASS+1)); else echo "KO  $2"; FAIL=$((FAIL+1)); fi; }

run() { # <dossier mock> [args…] → code de sortie, sortie dans $1/out.txt
  local dir="$1"; shift
  (cd "$ROOT" && PATH="$WORK/bin:$PATH" MOCK_DIR="$dir" RETRY_DELAY=0 bash infra/aws/deploy-from-local.sh "$@" > "$dir/out.txt" 2>&1)
}

# 1. Déploiement nominal : tout est déposé, vérifié, puis déployé.
D1="$WORK/nominal"; mkdir -p "$D1"
run "$D1"; code=$?
ok $code "nominal : succès"
TAG=$(ls "$D1/s3/deploy/" | sed -n 's/^bundle-\(.*\)\.tgz$/\1/p')
[ -n "$TAG" ] && [ -f "$D1/s3/build/source-$TAG.zip" ] && [ -f "$D1/s3/build/commit-$TAG.txt" ]; ok $? "nominal : archive, script, commit et bundle déposés"
grep -q "bundle-$TAG" "$D1/ssm-1.json" 2>/dev/null; ok $((1-$?)) "nominal : le bundle est déposé AVANT la construction (non cité dans la commande de build)"
grep -q "image inspect kaza-web:$TAG" "$D1/ssm-2.json"; ok $? "nominal : présence de l'image vérifiée avant migrations"
grep -q "stat -c %s" "$D1/ssm-2.json" && grep -q "/tmp/bundle.tgz" "$D1/ssm-2.json"; ok $? "nominal : téléchargement du bundle avec contrôle de taille"
grep -q 'for i in $(seq 1 3)' "$D1/ssm-2.json"; ok $? "nominal : téléchargement avec 3 tentatives"

# 2. Incident du 29/11 : deux envois « réussis » sans fichier, le 3e passe.
D2="$WORK/retry"; mkdir -p "$D2"
MOCK_FAIL_PUT=2 run "$D2"; code=$?
ok $code "envoi perdu deux fois puis réussi : succès"
grep -q "envoi 1/3" "$D2/out.txt" && grep -q "envoi 2/3" "$D2/out.txt"; ok $? "envoi perdu : nouvelles tentatives signalées"

# 3. Envoi toujours perdu : arrêt avant toute construction ou bascule.
D3="$WORK/lost"; mkdir -p "$D3"
MOCK_FAIL_PUT=99 run "$D3"; code=$?
[ $code -ne 0 ]; ok $? "envoi toujours perdu : échec"
grep -q "après 3 tentatives" "$D3/out.txt"; ok $? "envoi toujours perdu : message explicite"
[ ! -f "$D3/ssm-1.json" ]; ok $? "envoi toujours perdu : aucune commande envoyée au serveur"

# 4. Échec du déploiement (après construction) : la reprise est proposée.
D4="$WORK/ssmfail"; mkdir -p "$D4"
MOCK_SSM_FAIL_ON=2 run "$D4"; code=$?
[ $code -ne 0 ]; ok $? "échec serveur : code d'erreur"
grep -q -- "--resume" "$D4/out.txt"; ok $? "échec serveur : commande de reprise affichée"

# 5. Reprise : pas de reconstruction, bundle renvoyé, image vérifiée.
D5="$WORK/resume"; mkdir -p "$D5"; cp -r "$D1/s3" "$D5/"; rm -f "$D5/s3/deploy/"*
run "$D5" --resume "$TAG"; code=$?
ok $code "reprise : succès"
[ ! -f "$D5/ssm-2.json" ] && grep -q "image inspect kaza-web:$TAG" "$D5/ssm-1.json"; ok $? "reprise : une seule commande serveur (pas de build), image vérifiée"
[ -f "$D5/s3/deploy/bundle-$TAG.tgz" ]; ok $? "reprise : bundle redéposé"

# 6. Reprise refusée si le déploiement est inconnu ou si le code a changé.
D6="$WORK/resume-unknown"; mkdir -p "$D6"
run "$D6" --resume 19990101000000; code=$?
[ $code -ne 0 ] && grep -q "aucun déploiement" "$D6/out.txt"; ok $? "reprise d'un déploiement inconnu : refusée"
D7="$WORK/resume-other"; mkdir -p "$D7"; cp -r "$D1/s3" "$D7/"; echo "0000000000000000000000000000000000000000" > "$D7/s3/build/commit-$TAG.txt"
run "$D7" --resume "$TAG"; code=$?
[ $code -ne 0 ] && grep -q "construite depuis" "$D7/out.txt"; ok $? "reprise avec un autre commit : refusée"

rm -rf "$WORK"
rm -rf "$ROOT/.deploy-tmp"
echo
echo "$PASS réussis, $FAIL échoués"
[ "$FAIL" = 0 ]
