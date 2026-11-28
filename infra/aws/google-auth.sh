#!/usr/bin/env bash
# =============================================================================
# « Continuer avec Google » en DIRECT (Google ↔ immo-kaabo.com) — aucune page
# Cognito visible. Cognito reste en coulisses : une Lambda d'authentification
# personnalisée (CUSTOM_AUTH) accepte la preuve HMAC émise par le serveur
# Kaabo après vérification de l'ID token Google.
#
#   GOOGLE_CLIENT_ID=xxx.apps.googleusercontent.com AWS_PROFILE=novakou ./infra/aws/google-auth.sh
# Prérequis : /kaza/prod/GOOGLE_CLIENT_SECRET (SecureString) dans SSM.
# Idempotent. Aucun secret n'est affiché.
# =============================================================================
set -euo pipefail
export AWS_REGION="${AWS_REGION:-eu-north-1}" AWS_PAGER="" MSYS_NO_PATHCONV=1 PYTHONUTF8=1
cd "$(dirname "$0")"

: "${GOOGLE_CLIENT_ID:?GOOGLE_CLIENT_ID manquant}"
SSM="/kaza/prod"
ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"
POOL_ID="$(aws ssm get-parameter --name $SSM/COGNITO_USER_POOL_ID --query Parameter.Value --output text)"
CLIENT_ID="$(aws ssm get-parameter --name $SSM/COGNITO_CLIENT_ID --query Parameter.Value --output text)"
FN="kaza-google-link"
ROLE="kaza-google-link-lambda"

param_exists() { aws ssm get-parameter --name "$1" >/dev/null 2>&1; }

echo "==> Secret de liaison"
param_exists $SSM/GOOGLE_LINK_SECRET || \
  aws ssm put-parameter --name $SSM/GOOGLE_LINK_SECRET --type SecureString \
    --value "$(openssl rand -hex 32)" >/dev/null
param_exists $SSM/GOOGLE_CLIENT_SECRET || { echo "GOOGLE_CLIENT_SECRET absent de SSM"; exit 1; }

echo "==> Rôle IAM de la Lambda"
if ! aws iam get-role --role-name "$ROLE" >/dev/null 2>&1; then
  aws iam create-role --role-name "$ROLE" --assume-role-policy-document \
    '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
  aws iam attach-role-policy --role-name "$ROLE" --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
  sleep 12
fi

echo "==> Fonction Lambda"
# Chemin relatif : l'AWS CLI Windows ne résout pas /tmp de Git Bash.
TMP=".lambda-build"
rm -rf "$TMP" && mkdir -p "$TMP"
cp lambda/google-link/index.mjs "$TMP/"
(cd "$TMP" && python -c "import zipfile; z=zipfile.ZipFile('fn.zip','w'); z.write('index.mjs'); z.close()")
ENVJSON="$(python -c "import json,sys; print(json.dumps({'Variables': {'LINK_SECRET': sys.argv[1]}}))" \
  "$(aws ssm get-parameter --name $SSM/GOOGLE_LINK_SECRET --with-decryption --query Parameter.Value --output text)")"
if aws lambda get-function --function-name "$FN" >/dev/null 2>&1; then
  aws lambda update-function-code --function-name "$FN" --zip-file "fileb://$TMP/fn.zip" >/dev/null
  aws lambda wait function-updated --function-name "$FN"
  aws lambda update-function-configuration --function-name "$FN" --environment "$ENVJSON" >/dev/null
else
  aws lambda create-function --function-name "$FN" --runtime nodejs22.x --handler index.handler \
    --role "arn:aws:iam::${ACCOUNT_ID}:role/${ROLE}" --zip-file "fileb://$TMP/fn.zip" \
    --timeout 5 --memory-size 128 --environment "$ENVJSON" >/dev/null
fi
unset ENVJSON
rm -rf "$TMP"
aws lambda wait function-active-v2 --function-name "$FN"
FN_ARN="$(aws lambda get-function --function-name "$FN" --query Configuration.FunctionArn --output text)"
aws lambda add-permission --function-name "$FN" --statement-id cognito-invoke \
  --action lambda:InvokeFunction --principal cognito-idp.amazonaws.com \
  --source-arn "arn:aws:cognito-idp:${AWS_REGION}:${ACCOUNT_ID}:userpool/${POOL_ID}" >/dev/null 2>&1 || true

echo "==> Déclencheurs Cognito (configuration du pool conservée)"
# UpdateUserPool remet à défaut tout champ omis : on renvoie la config actuelle.
aws cognito-idp describe-user-pool --user-pool-id "$POOL_ID" --output json > pool.json
python - "$FN_ARN" <<'PY'
import json, sys
arn = sys.argv[1]
p = json.load(open("pool.json"))["UserPool"]
keep = ["Policies","DeletionProtection","AutoVerifiedAttributes","VerificationMessageTemplate",
        "UserAttributeUpdateSettings","DeviceConfiguration","EmailConfiguration","UserPoolTags",
        "AdminCreateUserConfig","UserPoolAddOns","AccountRecoverySetting","UserPoolTier"]
out = {"UserPoolId": p["Id"]}
for k in keep:
    if k in p and p[k] not in (None, {}, []):
        out[k] = p[k]
lc = dict(p.get("LambdaConfig") or {})
lc.update({"DefineAuthChallenge": arn, "CreateAuthChallenge": arn, "VerifyAuthChallengeResponse": arn})
out["LambdaConfig"] = lc
# Champs en lecture seule renvoyés par describe dans certaines sous-structures
out.get("AdminCreateUserConfig", {}).pop("UnusedAccountValidityDays", None)
json.dump(out, open("pool-update.json", "w"))
PY
aws cognito-idp update-user-pool --cli-input-json file://pool-update.json >/dev/null
rm -f pool.json pool-update.json
# La MFA (TOTP optionnelle) se règle à part : on la remet explicitement.
aws cognito-idp set-user-pool-mfa-config --user-pool-id "$POOL_ID" \
  --software-token-mfa-configuration Enabled=true --mfa-configuration OPTIONAL >/dev/null

echo "==> Client applicatif : CUSTOM_AUTH, plus aucun OAuth Cognito"
aws cognito-idp update-user-pool-client --user-pool-id "$POOL_ID" --client-id "$CLIENT_ID" \
  --client-name kaza-web \
  --explicit-auth-flows ALLOW_USER_PASSWORD_AUTH ALLOW_REFRESH_TOKEN_AUTH ALLOW_CUSTOM_AUTH \
  --prevent-user-existence-errors ENABLED \
  --enable-token-revocation \
  --access-token-validity 60 --id-token-validity 60 --refresh-token-validity 30 \
  --token-validity-units AccessToken=minutes,IdToken=minutes,RefreshToken=days \
  --read-attributes email email_verified given_name family_name custom:role \
  --write-attributes given_name family_name \
  --supported-identity-providers COGNITO >/dev/null

echo "==> Suppression du fournisseur Google et du domaine Cognito"
aws cognito-idp delete-identity-provider --user-pool-id "$POOL_ID" --provider-name Google 2>/dev/null || true
DOMAIN="$(aws cognito-idp describe-user-pool --user-pool-id "$POOL_ID" --query 'UserPool.Domain' --output text)"
if [ -n "$DOMAIN" ] && [ "$DOMAIN" != "None" ]; then
  aws cognito-idp delete-user-pool-domain --user-pool-id "$POOL_ID" --domain "$DOMAIN" >/dev/null
fi
aws ssm delete-parameter --name $SSM/COGNITO_DOMAIN 2>/dev/null || true

echo "==> Paramètres de l'application"
aws ssm put-parameter --name $SSM/GOOGLE_CLIENT_ID --type String --overwrite --value "$GOOGLE_CLIENT_ID" >/dev/null
aws ssm put-parameter --name $SSM/GOOGLE_AUTH_ENABLED --type String --overwrite --value true >/dev/null
echo "Terminé. Redéployer l'application pour charger le nouveau code et les paramètres."
