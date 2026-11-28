#!/usr/bin/env bash
# =============================================================================
# Déploiement complet depuis un poste local, sans GitHub :
#   1. archive du code (fichiers suivis + nouveaux non ignorés) → S3
#   2. build de l'image sur AWS CodeBuild → ECR
#   3. bundle serveur (compose, Caddy, migrations) → S3
#   4. déploiement sur l'EC2 via SSM (migrations + redémarrage)
# Usage : AWS_PROFILE=novakou ./infra/aws/deploy-from-local.sh
# =============================================================================
set -euo pipefail
export AWS_REGION="${AWS_REGION:-eu-north-1}" AWS_PAGER="" MSYS_NO_PATHCONV=1
# Le CLI AWS (Python) sous Windows doit écrire en UTF-8 (journaux Next : ▲, ✓…)
export PYTHONUTF8=1 PYTHONIOENCODING=utf-8
cd "$(dirname "$0")/../.."

get() { aws ssm get-parameter --name "/kaza/prod/$1" --query Parameter.Value --output text; }
ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"
ECR_URI="$(get ECR_URI)"
BUCKET="$(get S3_BUCKET)"
INSTANCE_ID="$(get INSTANCE_ID)"
SITE_HOST="$(get SITE_HOST)"
TAG="$(date -u +%Y%m%d%H%M%S)"
TMP=".deploy-tmp"; rm -rf "$TMP"; mkdir -p "$TMP"

echo "==> Archive du code"
git ls-files -co --exclude-standard | while IFS= read -r f; do [ -f "$f" ] && echo "$f"; done > "$TMP/files.txt" || true
tar czf "$TMP/source.tgz" -T "$TMP/files.txt"
# CodeBuild attend un zip
(cd "$TMP" && mkdir src && tar xzf source.tgz -C src && cd src && python -c "import shutil; shutil.make_archive('../source', 'zip', '.')")
aws s3 cp "$TMP/source.zip" "s3://$BUCKET/build/source-$TAG.zip" --only-show-errors

run_ssm() { # commandes... → attend la fin, affiche la sortie, renvoie le statut
  local params
  params="$(python -c 'import json,sys; print(json.dumps({"commands": sys.argv[1:]}))' "$@")"
  local id
  id="$(aws ssm send-command --instance-ids "$INSTANCE_ID" --document-name AWS-RunShellScript     --timeout-seconds 3600 --parameters "$params" --query Command.CommandId --output text)"
  local st
  while :; do
    st="$(aws ssm get-command-invocation --command-id "$id" --instance-id "$INSTANCE_ID" --query Status --output text 2>/dev/null || echo Pending)"
    case "$st" in Pending|InProgress|Delayed) sleep 15 ;; *) break ;; esac
  done
  aws ssm get-command-invocation --command-id "$id" --instance-id "$INSTANCE_ID"     --query '[StandardOutputContent,StandardErrorContent]' --output text | tail -40
  echo "Statut SSM : $st"
  [ "$st" = "Success" ]
}

if [ "${BUILD_MODE:-ec2}" = "codebuild" ]; then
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
  aws s3 cp infra/aws/server/build-on-host.sh "s3://$BUCKET/build/build-on-host-$TAG.sh" --only-show-errors
  run_ssm "set -e"     "aws s3 cp s3://${BUCKET}/build/build-on-host-${TAG}.sh /tmp/build-on-host.sh --only-show-errors"     "SOURCE_S3=s3://${BUCKET}/build/source-${TAG}.zip SITE_URL=https://${SITE_HOST} TAG=${TAG} bash /tmp/build-on-host.sh"
  IMAGE="kaza-web:${TAG}"
fi

echo "==> Bundle serveur"
mkdir -p "$TMP/bundle/infra/aws" "$TMP/bundle/supabase"
cp infra/aws/server/* "$TMP/bundle/"
cp infra/aws/migrate.sh "$TMP/bundle/infra/aws/"
cp -r supabase/migrations supabase/seed.sql "$TMP/bundle/supabase/"
tar czf "$TMP/bundle.tgz" -C "$TMP/bundle" .
aws s3 cp "$TMP/bundle.tgz" "s3://$BUCKET/deploy/bundle-$TAG.tgz" --only-show-errors

echo "==> Déploiement EC2 ($INSTANCE_ID)"
STATUS=0
run_ssm "set -e" "mkdir -p /opt/kaza && cd /opt/kaza"   "aws s3 cp s3://${BUCKET}/deploy/bundle-${TAG}.tgz /tmp/bundle.tgz --only-show-errors"   "tar xzf /tmp/bundle.tgz -C /opt/kaza"   "KAZA_IMAGE=${IMAGE} bash /opt/kaza/deploy.sh" || STATUS=$?
rm -rf "$TMP"
exit $STATUS
