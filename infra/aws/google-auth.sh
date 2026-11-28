#!/usr/bin/env bash
# =============================================================================
# Active « Continuer avec Google » (fédération Cognito).
#   GOOGLE_CLIENT_ID=xxx.apps.googleusercontent.com AWS_PROFILE=novakou ./infra/aws/google-auth.sh
# Le code secret Google est lu dans SSM (/kaza/prod/GOOGLE_CLIENT_SECRET,
# SecureString, créé par le propriétaire du compte) et n'est jamais affiché.
# Idempotent.
# =============================================================================
set -euo pipefail
export AWS_REGION="${AWS_REGION:-eu-north-1}" AWS_PAGER="" MSYS_NO_PATHCONV=1 PYTHONUTF8=1

: "${GOOGLE_CLIENT_ID:?GOOGLE_CLIENT_ID manquant}"
SSM="/kaza/prod"
POOL_ID="$(aws ssm get-parameter --name $SSM/COGNITO_USER_POOL_ID --query Parameter.Value --output text)"
CLIENT_ID="$(aws ssm get-parameter --name $SSM/COGNITO_CLIENT_ID --query Parameter.Value --output text)"
SITE_HOST="$(aws ssm get-parameter --name $SSM/SITE_HOST --query Parameter.Value --output text)"
DOMAIN_PREFIX="${COGNITO_DOMAIN_PREFIX:-immo-kaabo}"
SECRET="$(aws ssm get-parameter --name $SSM/GOOGLE_CLIENT_SECRET --with-decryption --query Parameter.Value --output text)"

echo "==> Domaine Cognito"
aws cognito-idp describe-user-pool-domain --domain "$DOMAIN_PREFIX" --query 'DomainDescription.Status' --output text | grep -q ACTIVE || \
  aws cognito-idp create-user-pool-domain --user-pool-id "$POOL_ID" --domain "$DOMAIN_PREFIX" >/dev/null

echo "==> Fournisseur Google"
DETAILS="client_id=${GOOGLE_CLIENT_ID},client_secret=${SECRET},authorize_scopes=openid email profile"
MAPPING='email=email,email_verified=email_verified,given_name=given_name,family_name=family_name,username=sub'
if aws cognito-idp describe-identity-provider --user-pool-id "$POOL_ID" --provider-name Google >/dev/null 2>&1; then
  aws cognito-idp update-identity-provider --user-pool-id "$POOL_ID" --provider-name Google \
    --provider-details "$DETAILS" --attribute-mapping "$MAPPING" >/dev/null
else
  aws cognito-idp create-identity-provider --user-pool-id "$POOL_ID" --provider-name Google --provider-type Google \
    --provider-details "$DETAILS" --attribute-mapping "$MAPPING" >/dev/null
fi
unset SECRET DETAILS

echo "==> Client applicatif (OAuth code + PKCE)"
# update-user-pool-client remplace TOUTE la configuration : on renvoie
# l'ensemble des réglages (dont custom:role exclu des attributs modifiables).
aws cognito-idp update-user-pool-client --user-pool-id "$POOL_ID" --client-id "$CLIENT_ID" \
  --client-name kaza-web \
  --explicit-auth-flows ALLOW_USER_PASSWORD_AUTH ALLOW_REFRESH_TOKEN_AUTH \
  --prevent-user-existence-errors ENABLED \
  --enable-token-revocation \
  --access-token-validity 60 --id-token-validity 60 --refresh-token-validity 30 \
  --token-validity-units AccessToken=minutes,IdToken=minutes,RefreshToken=days \
  --read-attributes email email_verified given_name family_name custom:role \
  --write-attributes given_name family_name email \
  --supported-identity-providers COGNITO Google \
  --allowed-o-auth-flows code \
  --allowed-o-auth-scopes openid email profile \
  --allowed-o-auth-flows-user-pool-client \
  --callback-urls "https://${SITE_HOST}/auth/callback" \
  --logout-urls "https://${SITE_HOST}/" >/dev/null

aws ssm put-parameter --name $SSM/COGNITO_DOMAIN --type String --overwrite \
  --value "https://${DOMAIN_PREFIX}.auth.${AWS_REGION}.amazoncognito.com" >/dev/null
aws ssm put-parameter --name $SSM/GOOGLE_AUTH_ENABLED --type String --overwrite --value true >/dev/null
echo "Google activé. Redéployer (ou relancer deploy.sh) pour charger les paramètres."
