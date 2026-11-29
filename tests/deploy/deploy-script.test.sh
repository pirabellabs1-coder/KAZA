#!/usr/bin/env bash
# Tests du script de déploiement avec un faux AWS et un faux docker : aucun
# appel réel. Les commandes « envoyées au serveur » sont exécutées dans un bac à
# sable ; on vérifie leurs effets (déployé ou non, construit ou non).
# Le script testé est celui du dernier commit (clone temporaire du dépôt).
# Lancement : bash tests/deploy/deploy-script.test.sh
set -u
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WORK="$(mktemp -d)"
mkdir -p "$WORK/bin"
cp "$ROOT/tests/deploy/mock-aws.sh" "$WORK/bin/aws"
cp "$ROOT/tests/deploy/fake-docker.sh" "$WORK/bin/docker"
chmod +x "$WORK/bin/aws" "$WORK/bin/docker"
git clone -q "$ROOT" "$WORK/repo"
PASS=0; FAIL=0
ok() { if [ "$1" -eq 0 ]; then echo "OK  $2"; PASS=$((PASS+1)); else echo "KO  $2"; FAIL=$((FAIL+1)); fi; }
yes_() { if "$@"; then return 0; else return 1; fi; }
no_() { if "$@"; then return 1; else return 0; fi; }

run() { # <dossier mock> [args…] → code de sortie ; sortie dans <dossier>/out.txt
  local dir="$1"; shift
  mkdir -p "$dir"
  (cd "$WORK/repo" && PATH="$WORK/bin:$PATH" MOCK_DIR="$dir" RETRY_DELAY=0 SSM_POLL_DELAY=0 \
    bash infra/aws/deploy-from-local.sh "$@" > "$dir/out.txt" 2>&1)
}
deployed() { [ -f "$1/deployed" ]; }
built() { [ -f "$1/built" ]; }
puts_to() { grep -q "^$2" "$1/put-log" 2>/dev/null; }

# 1. Nominal
D="$WORK/s1"; run "$D"; c=$?
ok $c "1. nominal : succès"
TAG=$(ls "$D/s3/deploy/" | sed -n 's/^bundle-\(.*\)\.tgz$/\1/p')
yes_ deployed "$D"; ok $? "1. nominal : deploy.sh exécuté avec l'image kaza-web:$TAG"
grep -q "kaza-web:$TAG" "$D/deployed" 2>/dev/null; ok $? "1. nominal : bonne image transmise"
[ "$(cat "$D/bundle-before-ssm-1" 2>/dev/null)" = yes ]; ok $? "1. nominal : bundle déposé AVANT la construction"
[ -f "$D/s3/build/commit-$TAG.txt" ]; ok $? "1. nominal : commit enregistré"

# 2. Incident du 29/11 : le bundle « part » deux fois sans arriver, puis passe.
D="$WORK/s2"; MOCK_FAIL_KEY=deploy/ MOCK_FAIL_PUT=2 run "$D"; c=$?
ok $c "2. bundle perdu 2 fois puis déposé : succès"
grep -q "envoi 2/3 de deploy/bundle" "$D/out.txt"; ok $? "2. nouvelles tentatives signalées"
yes_ deployed "$D"; ok $? "2. déployé"

# 3. Bundle jamais déposé : arrêt avant toute construction ni bascule.
D="$WORK/s3"; MOCK_FAIL_KEY=deploy/ MOCK_FAIL_PUT=99 run "$D"; c=$?
[ $c -ne 0 ]; ok $? "3. bundle jamais déposé : échec"
grep -q "après 3 tentatives" "$D/out.txt"; ok $? "3. message explicite"
no_ built "$D"; ok $? "3. aucune construction lancée"
no_ deployed "$D"; ok $? "3. aucune bascule"

# 4. Téléchargement du bundle impossible côté serveur : pas de bascule, reprise proposée.
D="$WORK/s4"; MOCK_FAIL_GET_KEY=deploy/ run "$D"; c=$?
[ $c -ne 0 ]; ok $? "4. téléchargement serveur impossible : échec"
grep -q "téléchargement 3/3 de deploy/bundle" "$D/out.txt"; ok $? "4. 3 tentatives côté serveur"
no_ deployed "$D"; ok $? "4. deploy.sh (migrations) non exécuté"
grep -q -- "--resume" "$D/out.txt"; ok $? "4. commande de reprise affichée"

# 5. Image absente après la construction : pas de migration ni de bascule.
D="$WORK/s5"; MOCK_BUILD_NOIMAGE=1 run "$D"; c=$?
[ $c -ne 0 ]; ok $? "5. image absente : échec"
no_ deployed "$D"; ok $? "5. deploy.sh (migrations) non exécuté"

# 6. Reprise après l'échec 4 : pas de reconstruction, bundle existant réutilisé.
D6="$WORK/s6"; mkdir -p "$D6"; cp -r "$WORK/s4/s3" "$WORK/s4/images" "$D6/"
TAG4=$(ls "$WORK/s4/s3/deploy/" | sed -n 's/^bundle-\(.*\)\.tgz$/\1/p')
run "$D6" --resume "$TAG4"; c=$?
ok $c "6. reprise : succès"
no_ built "$D6"; ok $? "6. reprise : aucune reconstruction"
no_ puts_to "$D6" deploy/; ok $? "6. reprise : bundle existant réutilisé (aucun nouvel envoi)"
grep -q "kaza-web:$TAG4" "$D6/deployed" 2>/dev/null; ok $? "6. reprise : déployé avec l'image $TAG4"

# 7. Reprises refusées.
D="$WORK/s7a"; run "$D" --resume 19990101000000; c=$?
[ $c -ne 0 ] && grep -q "aucun déploiement" "$D/out.txt"; ok $? "7. reprise d'un déploiement inconnu : refusée"
D="$WORK/s7b"; mkdir -p "$D"; cp -r "$WORK/s4/s3" "$D/"; echo 0000000000000000000000000000000000000000 > "$D/s3/build/commit-$TAG4.txt"
run "$D" --resume "$TAG4"; c=$?
[ $c -ne 0 ] && grep -q "construite depuis" "$D/out.txt"; ok $? "7. reprise avec un autre commit : refusée"
D="$WORK/s7c"; run "$D" --resume "2026; rm -rf /"; c=$?
[ $c -ne 0 ] && grep -q "TAG invalide" "$D/out.txt"; ok $? "7. TAG invalide : refusé"
D="$WORK/s7d"; BUILD_MODE=codebuild run "$D" --resume "$TAG4"; c=$?
[ $c -ne 0 ] && grep -q "ne gère que" "$D/out.txt"; ok $? "7. reprise en mode CodeBuild : refusée"

# 8. Modification non commitée dans supabase/ : déploiement refusé avant tout envoi.
echo "-- test" >> "$WORK/repo/supabase/seed.sql"
D="$WORK/s8"; run "$D"; c=$?
[ $c -ne 0 ] && grep -q "non commitées" "$D/out.txt"; ok $? "8. modification non commitée : refusé"
[ ! -f "$D/put-log" ]; ok $? "8. aucun envoi S3"
(cd "$WORK/repo" && git checkout -q -- supabase/seed.sql)

rm -rf "$WORK"
echo
echo "$PASS réussis, $FAIL échoués"
[ "$FAIL" = 0 ]
