#!/usr/bin/env bash
# =============================================================================
# Déploiement complet depuis un poste local, sans GitHub :
#   1. archive du code du COMMIT (git archive, jamais le dossier de travail) → S3
#   2. bundle serveur (compose, Caddy, migrations) → S3
#      → chaque fichier est vérifié (présence + taille) AVANT toute construction
#   3. build de l'image (sur l'EC2 par défaut, ou CodeBuild)
#   4. déploiement sur l'EC2 via SSM (vérification de l'image, migrations,
#      redémarrage)
#
# Usage :
#   AWS_PROFILE=novakou ./infra/aws/deploy-from-local.sh
#   AWS_PROFILE=novakou ./infra/aws/deploy-from-local.sh --resume <TAG>
#     Reprend un déploiement interrompu APRÈS la construction de l'image <TAG>
#     (image déjà présente sur l'EC2, mode de build EC2) : réutilise le bundle
#     déjà déposé et vérifié pour <TAG> et déploie, sans reconstruire.
#     Refusé si le code local n'est plus celui de <TAG>.
#
# Pré-requis : aucune modification non commitée dans supabase/ et infra/aws/ ; seul le commit est déployé.
# (le bundle doit correspondre exactement au commit déployé).
#
# Fiabilité des transferts (incident du 29/11 : un bundle absent de S3 sans
# erreur affichée) : chaque envoi est vérifié (présence et taille identique),
# jusqu'à 3 tentatives ; chaque téléchargement côté serveur aussi.
# =============================================================================
set -euo pipefail
export AWS_REGION="${AWS_REGION:-eu-north-1}" AWS_PAGER="" MSYS_NO_PATHCONV=1
# Le CLI AWS (Python) sous Windows doit écrire en UTF-8 (journaux Next : ▲, ✓…)
export PYTHONUTF8=1 PYTHONIOENCODING=utf-8
cd "$(dirname "$0")/../.."

MAX_TRIES="${MAX_TRIES:-3}"
RETRY_DELAY="${RETRY_DELAY:-5}"

RESUME_TAG=""
if [ "${1:-}" = "--resume" ]; then
  RESUME_TAG="${2:?Usage : --resume <TAG>}"
  [[ "$RESUME_TAG" =~ ^[0-9]{14}$ ]] || { echo "ERREUR : TAG invalide (14 chiffres attendus) : $RESUME_TAG" >&2; exit 1; }
  if [ "${BUILD_MODE:-ec2}" = "codebuild" ]; then
    echo "ERREUR : --resume ne gère que les images construites sur l'EC2." >&2
    exit 1
  fi
fi

get() { aws ssm get-parameter --name "/kaza/prod/$1" --query Parameter.Value --output text | tr -d '\r'; }

# Taille d'un fichier local, en octets.
local_size() { wc -c < "$1" | tr -d ' \r'; }

# Taille d'un objet S3 (vide si absent ou illisible).
s3_size() {
  aws s3api head-object --bucket "$BUCKET" --key "$1" --query ContentLength --output text 2>/dev/null | tr -d '\r' || true
}

# Envoie un fichier vers s3://$BUCKET/<key>, vérifie présence et taille,
# jusqu'à MAX_TRIES tentatives. Échec = arrêt du déploiement.
s3_put() {
  local file="$1" key="$2" expected got i
  expected="$(local_size "$file")"
  if [ -z "$expected" ] || [ "$expected" -eq 0 ]; then
    echo "ERREUR : fichier local vide ou absent : $file" >&2
    return 1
  fi
  for i in $(seq 1 "$MAX_TRIES"); do
    aws s3 cp "$file" "s3://$BUCKET/$key" --only-show-errors || true
    got="$(s3_size "$key")"
    if [ "$got" = "$expected" ]; then
      echo "   ✓ s3://$BUCKET/$key ($got octets)"
      return 0
    fi
    echo "   ! envoi $i/$MAX_TRIES de $key : taille S3 « ${got:-absent} », attendue $expected" >&2
    [ "$i" -lt "$MAX_TRIES" ] && sleep "$RETRY_DELAY"
  done
  echo "ERREUR : $key non déposé correctement après $MAX_TRIES tentatives." >&2
  return 1
}

# Commande shell (pour l'EC2) qui télécharge un objet S3 avec nouvelles
# tentatives et contrôle de taille.
remote_get() { # <key> <destination> <taille attendue>
  printf 'ok=0; for i in $(seq 1 %s); do aws s3 cp "s3://%s/%s" "%s" --only-show-errors && [ "$(stat -c %%s "%s" 2>/dev/null)" = "%s" ] && { ok=1; break; }; echo "téléchargement $i/%s de %s échoué" >&2; sleep %s; done; [ "$ok" = 1 ] || { echo "ERREUR : %s introuvable ou incomplet" >&2; exit 1; }' \
    "$MAX_TRIES" "$BUCKET" "$1" "$2" "$2" "$3" "$MAX_TRIES" "$1" "$RETRY_DELAY" "$1"
}

ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text | tr -d '\r')"
ECR_URI="$(get ECR_URI)"
BUCKET="$(get S3_BUCKET)"
INSTANCE_ID="$(get INSTANCE_ID)"
SITE_HOST="$(get SITE_HOST)"
TAG="${RESUME_TAG:-$(date -u +%Y%m%d%H%M%S)}"
COMMIT="$(git rev-parse HEAD)"
TMP=".deploy-tmp"; rm -rf "$TMP"; mkdir -p "$TMP"

run_ssm() { # commandes... → attend la fin, affiche la sortie, renvoie le statut
  local params
  params="$(python -c 'import json,sys; print(json.dumps({"commands": sys.argv[1:]}))' "$@")"
  local id
  id="$(aws ssm send-command --instance-ids "$INSTANCE_ID" --document-name AWS-RunShellScript     --timeout-seconds 3600 --parameters "$params" --query Command.CommandId --output text | tr -d '\r')" || id=""
  [ -n "$id" ] || { echo "ERREUR : commande SSM non envoyée." >&2; return 1; }
  local st n=0
  while :; do
    st="$(aws ssm get-command-invocation --command-id "$id" --instance-id "$INSTANCE_ID" --query Status --output text 2>/dev/null | tr -d '\r' || echo Pending)"
    case "$st" in Pending|InProgress|Delayed|"") ;; *) break ;; esac
    n=$((n + 1))
    # Environ 1 h 05 au plus (la commande SSM elle-même expire à 1 h).
    if [ "$n" -gt "${SSM_MAX_POLLS:-260}" ]; then st="TimedOut"; break; fi
    sleep "${SSM_POLL_DELAY:-15}"
  done
  aws ssm get-command-invocation --command-id "$id" --instance-id "$INSTANCE_ID"     --query '[StandardOutputContent,StandardErrorContent]' --output text | tail -40
  echo "Statut SSM : $st"
  [ "$st" = "Success" ]
}

# --- Reprise : le code local doit être celui de l'image construite ----------
if [ -n "$RESUME_TAG" ]; then
  echo "==> Reprise du déploiement $TAG"
  aws s3 cp "s3://$BUCKET/build/commit-$TAG.txt" "$TMP/commit.txt" --only-show-errors \
    || { echo "ERREUR : aucun déploiement $TAG connu (build/commit-$TAG.txt absent)." >&2; exit 1; }
  BUILT_COMMIT="$(tr -d '\r\n ' < "$TMP/commit.txt")"
  if [ "$BUILT_COMMIT" != "$COMMIT" ]; then
    echo "ERREUR : l'image $TAG a été construite depuis $BUILT_COMMIT, le code local est $COMMIT." >&2
    exit 1
  fi
fi

# Le bundle (migrations, seed, scripts serveur) doit correspondre au commit.
# Fichiers suivis seulement : le bundle et le code venant du commit (git
# archive), un fichier non suivi (travail en cours) ne peut pas partir.
if [ -n "$(git status --porcelain --untracked-files=no -- supabase infra/aws)" ]; then
  echo "ERREUR : modifications non commitées dans supabase/ ou infra/aws/ : commitez avant de déployer." >&2
  exit 1
fi

# --- 1. Archive du code (déploiement complet seulement) ---------------------
if [ -z "$RESUME_TAG" ]; then
  echo "==> Archive du code ($TAG, commit $COMMIT)"
  # Le code de l'image vient du COMMIT (git archive), comme le bundle : l'image
  # correspond exactement à commit.txt, et une modification non commitée du
  # dossier de travail ne part jamais en production.
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    echo "   (modifications locales non commitées ignorées : seul le commit $COMMIT est déployé)"
  fi
  mkdir -p "$TMP/src"
  git archive "$COMMIT" | tar -x -C "$TMP/src"
  # CodeBuild attend un zip
  (cd "$TMP/src" && python -c "import shutil; shutil.make_archive('../source', 'zip', '.')")
  echo "$COMMIT" > "$TMP/commit.txt"
  s3_put "$TMP/source.zip" "build/source-$TAG.zip"
  git show "$COMMIT:infra/aws/server/build-on-host.sh" > "$TMP/build-on-host.sh"
  s3_put "$TMP/build-on-host.sh" "build/build-on-host-$TAG.sh"
  s3_put "$TMP/commit.txt" "build/commit-$TAG.txt"
fi

# --- 2. Bundle serveur : envoyé et vérifié AVANT la construction -----------
if [ -n "$RESUME_TAG" ] && [ -n "$(s3_size "deploy/bundle-$TAG.tgz")" ]; then
  # Reprise : on réutilise le bundle déposé et vérifié avec l'image.
  BUNDLE_SIZE="$(s3_size "deploy/bundle-$TAG.tgz")"
  echo "==> Bundle existant : deploy/bundle-$TAG.tgz ($BUNDLE_SIZE octets)"
else
  echo "==> Bundle serveur (depuis le commit $COMMIT)"
  # Pris dans le COMMIT, jamais dans le dossier de travail : une migration
  # écrite pendant un déploiement ne peut pas partir avec lui (incident du
  # 02/12 : 00084 créée pendant le déploiement de C3 avait été emportée).
  mkdir -p "$TMP/bundle/infra/aws" "$TMP/bundle/supabase" "$TMP/fromgit"
  git archive "$COMMIT" infra/aws/server infra/aws/migrate.sh supabase/migrations supabase/seed.sql | tar -x -C "$TMP/fromgit"
  cp "$TMP/fromgit/infra/aws/server/"* "$TMP/bundle/"
  cp "$TMP/fromgit/infra/aws/migrate.sh" "$TMP/bundle/infra/aws/"
  cp -r "$TMP/fromgit/supabase/migrations" "$TMP/fromgit/supabase/seed.sql" "$TMP/bundle/supabase/"
  tar czf "$TMP/bundle.tgz" -C "$TMP/bundle" .
  s3_put "$TMP/bundle.tgz" "deploy/bundle-$TAG.tgz"
  BUNDLE_SIZE="$(local_size "$TMP/bundle.tgz")"
fi

# --- 3. Construction de l'image ----------------------------------------------
if [ -n "$RESUME_TAG" ]; then
  IMAGE="kaza-web:${TAG}"
  echo "==> Image existante : $IMAGE (pas de reconstruction)"
elif [ "${BUILD_MODE:-ec2}" = "codebuild" ]; then
echo "==> Projet CodeBuild"
CB_ROLE="kaza-codebuild"
if ! aws iam get-role --role-name "$CB_ROLE" >/dev/null 2>&1; then
  aws iam create-role --role-name "$CB_ROLE" --assume-role-policy-document \
    '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"codebuild.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
  sleep 10
fi
aws iam put-role-policy --role-name "$CB_ROLE" --policy-name kaza-build --policy-document "$(cat <<JSON
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": ["logs:CreateLogGroup","logs:CreateLogStream","logs:PutLogEvents"], "Resource": "*" },
    { "Effect": "Allow", "Action": ["s3:GetObject","s3:GetObjectVersion"], "Resource": "arn:aws:s3:::${BUCKET}/build/*" },
    { "Effect": "Allow", "Action": "ecr:GetAuthorizationToken", "Resource": "*" },
    { "Effect": "Allow", "Action": ["ecr:BatchCheckLayerAvailability","ecr:InitiateLayerUpload","ecr:UploadLayerPart","ecr:CompleteLayerUpload","ecr:PutImage","ecr:BatchGetImage","ecr:GetDownloadUrlForLayer"],
      "Resource": "arn:aws:ecr:${AWS_REGION}:${ACCOUNT_ID}:repository/kaza-web" }
  ]
}
JSON
)"
if ! aws codebuild batch-get-projects --names kaza-web-build --query 'projects[0].name' --output text | grep -q kaza-web-build; then
  aws codebuild create-project --name kaza-web-build \
    --source "type=S3,location=${BUCKET}/build/source-${TAG}.zip,buildspec=infra/aws/buildspec.yml" \
    --artifacts type=NO_ARTIFACTS \
    --environment "type=LINUX_CONTAINER,image=aws/codebuild/amazonlinux-x86_64-standard:5.0,computeType=BUILD_GENERAL1_MEDIUM,privilegedMode=true" \
    --service-role "arn:aws:iam::${ACCOUNT_ID}:role/${CB_ROLE}" \
    --timeout-in-minutes 30 >/dev/null
fi

echo "==> Build de l'image ($TAG)"
BUILD_ID="$(aws codebuild start-build --project-name kaza-web-build \
  --source-location-override "${BUCKET}/build/source-${TAG}.zip" \
  --environment-variables-override \
    "name=ECR_URI,value=${ECR_URI}" "name=IMAGE_TAG,value=${TAG}" "name=SITE_URL,value=https://${SITE_HOST}" \
  --query build.id --output text)"
while :; do
  STATUS="$(aws codebuild batch-get-builds --ids "$BUILD_ID" --query 'builds[0].buildStatus' --output text)"
  [ "$STATUS" = "IN_PROGRESS" ] || break
  sleep 20
done
echo "Build : $STATUS"
if [ "$STATUS" != "SUCCEEDED" ]; then
  GROUP="$(aws codebuild batch-get-builds --ids "$BUILD_ID" --query 'builds[0].logs.groupName' --output text)"
  STREAM="$(aws codebuild batch-get-builds --ids "$BUILD_ID" --query 'builds[0].logs.streamName' --output text)"
  aws logs get-log-events --log-group-name "$GROUP" --log-stream-name "$STREAM" --limit 60 --query 'events[].message' --output text | tail -60
  exit 1
fi
  IMAGE="${ECR_URI}:${TAG}"
else
  echo "==> Build de l'image sur l'EC2 ($TAG)"
  SOURCE_SIZE="$(local_size "$TMP/source.zip")"
  SCRIPT_SIZE="$(local_size infra/aws/server/build-on-host.sh)"
  run_ssm "set -e" \
    "$(remote_get "build/build-on-host-${TAG}.sh" /tmp/build-on-host.sh "$SCRIPT_SIZE")" \
    "SOURCE_S3=s3://${BUCKET}/build/source-${TAG}.zip SOURCE_SIZE=${SOURCE_SIZE} SITE_URL=https://${SITE_HOST} TAG=${TAG} bash /tmp/build-on-host.sh"
  IMAGE="kaza-web:${TAG}"
fi

# --- 4. Déploiement : rien ne bascule si l'image ou le bundle manquent -------
echo "==> Déploiement EC2 ($INSTANCE_ID)"
IMAGE_CHECK=":"
if [ "${IMAGE#kaza-web:}" != "$IMAGE" ]; then
  # Image construite sur l'EC2 : elle doit y être présente avant les migrations.
  IMAGE_CHECK="docker image inspect ${IMAGE} >/dev/null 2>&1 || { echo 'ERREUR : image ${IMAGE} absente du serveur' >&2; exit 1; }"
fi
STATUS=0
run_ssm "set -e" \
  "$IMAGE_CHECK" \
  "mkdir -p /opt/kaza && cd /opt/kaza" \
  "$(remote_get "deploy/bundle-${TAG}.tgz" /tmp/bundle.tgz "$BUNDLE_SIZE")" \
  "tar xzf /tmp/bundle.tgz -C /opt/kaza" \
  "KAZA_IMAGE=${IMAGE} bash /opt/kaza/deploy.sh" || STATUS=$?
rm -rf "$TMP"
if [ "$STATUS" -ne 0 ]; then
  echo "Déploiement interrompu. Si l'image ${TAG} est construite, reprendre avec :" >&2
  echo "  AWS_PROFILE=${AWS_PROFILE:-novakou} bash infra/aws/deploy-from-local.sh --resume ${TAG}" >&2
fi
exit $STATUS
