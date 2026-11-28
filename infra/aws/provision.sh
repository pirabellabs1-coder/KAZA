#!/usr/bin/env bash
# =============================================================================
# KAZA — Provisionnement AWS (eu-north-1). Idempotent : relançable sans danger,
# chaque ressource existante est réutilisée.
#
# Crée :
#   - security groups (web : 80/443 publics ; db : 5432 depuis web uniquement)
#   - RDS PostgreSQL 17 (privé, chiffré ; sauvegardes 1 j sur le plan gratuit AWS,
#     DB_BACKUP_DAYS=7 une fois le compte passé en plan payant)
#   - Cognito User Pool + client applicatif (sans auto-inscription publique)
#   - bucket S3 privé + CloudFront (OAC) pour les préfixes publics
#   - dépôt ECR, rôle IAM + EC2 t3.small (SSM, pas de SSH) + IP élastique
#   - paramètres SSM /kaza/prod/* (secrets en SecureString)
#   - rôle OIDC GitHub Actions (déploiement sans clé longue durée)
#
# Usage : AWS_PROFILE=novakou ./infra/aws/provision.sh
# Aucun secret n'est affiché dans la sortie.
# =============================================================================
set -euo pipefail

export AWS_REGION="${AWS_REGION:-eu-north-1}"
export AWS_PAGER=""
# Git Bash (Windows) convertit "/kaza/prod/..." en chemin Windows : à désactiver.
export MSYS_NO_PATHCONV=1
APP="kaza"
ENV="prod"
ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"
GITHUB_REPO="${GITHUB_REPO:-pirabellabs1-coder/KAZA}"
BUCKET="${APP}-media-${ACCOUNT_ID}-eun1"
SSM_PREFIX="/${APP}/${ENV}"
TAGS="Key=Project,Value=${APP} Key=Env,Value=${ENV}"

log() { printf '\n==> %s\n' "$*"; }
put_param() { # nom valeur [String|SecureString]
  aws ssm put-parameter --name "${SSM_PREFIX}/$1" --value "$2" --type "${3:-String}" --overwrite >/dev/null
}
get_param() { aws ssm get-parameter --name "${SSM_PREFIX}/$1" --with-decryption --query Parameter.Value --output text 2>/dev/null || true; }

VPC_ID="$(aws ec2 describe-vpcs --filters Name=isDefault,Values=true --query 'Vpcs[0].VpcId' --output text)"
SUBNETS="$(aws ec2 describe-subnets --filters Name=vpc-id,Values="$VPC_ID" Name=default-for-az,Values=true --query 'Subnets[].SubnetId' --output text)"
FIRST_SUBNET="$(echo "$SUBNETS" | awk '{print $1}')"

# -----------------------------------------------------------------------------
log "Security groups"
sg_id() { aws ec2 describe-security-groups --filters Name=group-name,Values="$1" Name=vpc-id,Values="$VPC_ID" --query 'SecurityGroups[0].GroupId' --output text; }
WEB_SG="$(sg_id ${APP}-web-sg)"
if [ "$WEB_SG" = "None" ]; then
  WEB_SG="$(aws ec2 create-security-group --group-name ${APP}-web-sg --description "KAZA web (HTTP/HTTPS)" --vpc-id "$VPC_ID" --query GroupId --output text)"
  aws ec2 authorize-security-group-ingress --group-id "$WEB_SG" --ip-permissions \
    'IpProtocol=tcp,FromPort=80,ToPort=80,IpRanges=[{CidrIp=0.0.0.0/0}],Ipv6Ranges=[{CidrIpv6=::/0}]' \
    'IpProtocol=tcp,FromPort=443,ToPort=443,IpRanges=[{CidrIp=0.0.0.0/0}],Ipv6Ranges=[{CidrIpv6=::/0}]' >/dev/null
fi
DB_SG="$(sg_id ${APP}-db-sg)"
if [ "$DB_SG" = "None" ]; then
  DB_SG="$(aws ec2 create-security-group --group-name ${APP}-db-sg --description "KAZA RDS (5432 depuis web)" --vpc-id "$VPC_ID" --query GroupId --output text)"
  aws ec2 authorize-security-group-ingress --group-id "$DB_SG" --protocol tcp --port 5432 --source-group "$WEB_SG" >/dev/null
fi
echo "web=$WEB_SG db=$DB_SG"

# -----------------------------------------------------------------------------
log "RDS PostgreSQL"
DB_ID="${APP}-db"
if ! aws rds describe-db-instances --db-instance-identifier "$DB_ID" >/dev/null 2>&1; then
  aws rds create-db-subnet-group --db-subnet-group-name ${APP}-db-subnets \
    --db-subnet-group-description "KAZA" --subnet-ids $SUBNETS >/dev/null 2>&1 || true
  DB_PASSWORD="$(openssl rand -base64 36 | tr -dc 'A-Za-z0-9' | head -c 32)"
  aws rds create-db-instance \
    --db-instance-identifier "$DB_ID" \
    --engine postgres --engine-version 17 \
    --db-instance-class db.t4g.micro \
    --allocated-storage 20 --storage-type gp3 --max-allocated-storage 100 \
    --master-username kaza_admin --master-user-password "$DB_PASSWORD" \
    --db-name kaza \
    --vpc-security-group-ids "$DB_SG" --db-subnet-group-name ${APP}-db-subnets \
    --no-publicly-accessible --storage-encrypted \
    --backup-retention-period "${DB_BACKUP_DAYS:-1}" --copy-tags-to-snapshot \
    --deletion-protection \
    --tags $TAGS >/dev/null
  put_param DB_PASSWORD "$DB_PASSWORD" SecureString
  echo "RDS en création (≈ 10 min)…"
fi
aws rds wait db-instance-available --db-instance-identifier "$DB_ID"
DB_HOST="$(aws rds describe-db-instances --db-instance-identifier "$DB_ID" --query 'DBInstances[0].Endpoint.Address' --output text)"
DB_PASSWORD="$(get_param DB_PASSWORD)"
if [ -z "$DB_PASSWORD" ] || [ "$DB_PASSWORD" = "None" ]; then
  # Mot de passe maître perdu (ex. échec d'enregistrement SSM) : on le régénère.
  DB_PASSWORD="$(openssl rand -base64 36 | tr -dc 'A-Za-z0-9' | head -c 32)"
  put_param DB_PASSWORD "$DB_PASSWORD" SecureString
  aws rds modify-db-instance --db-instance-identifier "$DB_ID" --master-user-password "$DB_PASSWORD" --apply-immediately >/dev/null
  sleep 30
  aws rds wait db-instance-available --db-instance-identifier "$DB_ID"
fi
put_param DATABASE_URL "postgres://kaza_admin:${DB_PASSWORD}@${DB_HOST}:5432/kaza" SecureString
echo "RDS prêt : $DB_HOST"

# -----------------------------------------------------------------------------
log "Cognito"
POOL_ID="$(aws cognito-idp list-user-pools --max-results 60 --query "UserPools[?Name=='${APP}-users'].Id | [0]" --output text)"
if [ "$POOL_ID" = "None" ]; then
  POOL_ID="$(aws cognito-idp create-user-pool --pool-name ${APP}-users \
    --username-attributes email \
    --username-configuration CaseSensitive=false \
    --admin-create-user-config AllowAdminCreateUserOnly=true \
    --policies 'PasswordPolicy={MinimumLength=8,RequireUppercase=false,RequireLowercase=false,RequireNumbers=false,RequireSymbols=false,TemporaryPasswordValidityDays=7}' \
    --schema 'Name=role,AttributeDataType=String,Mutable=true,DeveloperOnlyAttribute=false,StringAttributeConstraints={MinLength=1,MaxLength=20}' \
    --account-recovery-setting 'RecoveryMechanisms=[{Priority=1,Name=admin_only}]' \
    --deletion-protection ACTIVE \
    --user-pool-tags Project=${APP},Env=${ENV} \
    --query UserPool.Id --output text)"
  aws cognito-idp set-user-pool-mfa-config --user-pool-id "$POOL_ID" \
    --software-token-mfa-configuration Enabled=true --mfa-configuration OPTIONAL >/dev/null
fi
CLIENT_ID="$(aws cognito-idp list-user-pool-clients --user-pool-id "$POOL_ID" --query "UserPoolClients[?ClientName=='${APP}-web'].ClientId | [0]" --output text)"
if [ "$CLIENT_ID" = "None" ]; then
  # IMPORTANT : custom:role n'est PAS dans write-attributes → un utilisateur ne
  # peut pas s'auto-promouvoir ADMIN avec son access token. Seules les API
  # Admin* (serveur) modifient le rôle.
  CLIENT_ID="$(aws cognito-idp create-user-pool-client --user-pool-id "$POOL_ID" \
    --client-name ${APP}-web --no-generate-secret \
    --explicit-auth-flows ALLOW_USER_PASSWORD_AUTH ALLOW_REFRESH_TOKEN_AUTH \
    --prevent-user-existence-errors ENABLED \
    --enable-token-revocation \
    --access-token-validity 60 --id-token-validity 60 --refresh-token-validity 30 \
    --token-validity-units AccessToken=minutes,IdToken=minutes,RefreshToken=days \
    --read-attributes email email_verified given_name family_name custom:role \
    --write-attributes given_name family_name \
    --query UserPoolClient.ClientId --output text)"
fi
put_param COGNITO_USER_POOL_ID "$POOL_ID"
put_param COGNITO_CLIENT_ID "$CLIENT_ID"
echo "pool=$POOL_ID client=$CLIENT_ID"

# -----------------------------------------------------------------------------
log "S3 + CloudFront"
if ! aws s3api head-bucket --bucket "$BUCKET" 2>/dev/null; then
  aws s3api create-bucket --bucket "$BUCKET" --create-bucket-configuration LocationConstraint="$AWS_REGION" >/dev/null
  aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration \
    BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
  aws s3api put-bucket-encryption --bucket "$BUCKET" --server-side-encryption-configuration \
    '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"},"BucketKeyEnabled":true}]}'
  aws s3api put-bucket-ownership-controls --bucket "$BUCKET" --ownership-controls 'Rules=[{ObjectOwnership=BucketOwnerEnforced}]'
  aws s3api put-bucket-tagging --bucket "$BUCKET" --tagging "TagSet=[{Key=Project,Value=${APP}},{Key=Env,Value=${ENV}}]"
fi

OAC_ID="$(aws cloudfront list-origin-access-controls --query "OriginAccessControlList.Items[?Name=='${APP}-media-oac'].Id | [0]" --output text)"
if [ "$OAC_ID" = "None" ]; then
  OAC_ID="$(aws cloudfront create-origin-access-control --origin-access-control-config \
    "Name=${APP}-media-oac,SigningProtocol=sigv4,SigningBehavior=always,OriginAccessControlOriginType=s3" \
    --query OriginAccessControl.Id --output text)"
fi

DIST_ID="$(aws cloudfront list-distributions --query "DistributionList.Items[?Comment=='${APP}-media'].Id | [0]" --output text)"
if [ "$DIST_ID" = "None" ]; then
  ORIGIN_DOMAIN="${BUCKET}.s3.${AWS_REGION}.amazonaws.com"
  CF_CONFIG="$(cat <<JSON
{
  "CallerReference": "${APP}-media-$(date +%s)",
  "Comment": "${APP}-media",
  "Enabled": true,
  "HttpVersion": "http2and3",
  "PriceClass": "PriceClass_100",
  "Origins": { "Quantity": 1, "Items": [ {
    "Id": "s3-media", "DomainName": "${ORIGIN_DOMAIN}",
    "S3OriginConfig": { "OriginAccessIdentity": "" },
    "OriginAccessControlId": "${OAC_ID}"
  } ] },
  "DefaultCacheBehavior": {
    "TargetOriginId": "s3-media",
    "ViewerProtocolPolicy": "redirect-to-https",
    "AllowedMethods": { "Quantity": 2, "Items": ["GET","HEAD"] },
    "Compress": true,
    "CachePolicyId": "658327ea-f89d-4fab-a63d-7e88639e58f6"
  }
}
JSON
)"
  DIST_ID="$(aws cloudfront create-distribution --distribution-config "$CF_CONFIG" --query Distribution.Id --output text)"
fi
CF_DOMAIN="$(aws cloudfront get-distribution --id "$DIST_ID" --query Distribution.DomainName --output text)"

# Seuls les préfixes publics sont lisibles, et uniquement via CloudFront.
POLICY="$(cat <<JSON
{
  "Version": "2012-10-17",
  "Statement": [ {
    "Sid": "CloudFrontPublicPrefixes",
    "Effect": "Allow",
    "Principal": { "Service": "cloudfront.amazonaws.com" },
    "Action": "s3:GetObject",
    "Resource": [ "arn:aws:s3:::${BUCKET}/avatars/*", "arn:aws:s3:::${BUCKET}/property-photos/*", "arn:aws:s3:::${BUCKET}/property-videos/*" ],
    "Condition": { "StringEquals": { "AWS:SourceArn": "arn:aws:cloudfront::${ACCOUNT_ID}:distribution/${DIST_ID}" } }
  } ]
}
JSON
)"
aws s3api put-bucket-policy --bucket "$BUCKET" --policy "$POLICY"
# Envoi direct navigateur → S3 (vidéos, POST présigné) : seulement depuis le site.
SITE_ORIGINS="\"https://$(get_param SITE_HOST)\",\"https://www.$(get_param SITE_HOST)\""
[ -n "${EXTRA_ORIGINS:-}" ] && SITE_ORIGINS="${SITE_ORIGINS},${EXTRA_ORIGINS}"
aws s3api put-bucket-cors --bucket "$BUCKET" --cors-configuration "{
  \"CORSRules\": [ { \"AllowedOrigins\": [ ${SITE_ORIGINS} ], \"AllowedMethods\": [\"POST\"],
                    \"AllowedHeaders\": [\"*\"], \"MaxAgeSeconds\": 3000 } ] }"
put_param S3_BUCKET "$BUCKET"
put_param S3_PUBLIC_BASE_URL "https://${CF_DOMAIN}"
echo "bucket=$BUCKET cdn=https://${CF_DOMAIN}"

# -----------------------------------------------------------------------------
log "ECR"
aws ecr describe-repositories --repository-names ${APP}-web >/dev/null 2>&1 || \
  aws ecr create-repository --repository-name ${APP}-web --image-scanning-configuration scanOnPush=true \
    --encryption-configuration encryptionType=AES256 >/dev/null
aws ecr put-lifecycle-policy --repository-name ${APP}-web --lifecycle-policy-text \
  '{"rules":[{"rulePriority":1,"description":"Garder 10 images","selection":{"tagStatus":"any","countType":"imageCountMoreThan","countNumber":10},"action":{"type":"expire"}}]}' >/dev/null
ECR_URI="${ACCOUNT_ID}.dkr.ecr.${AWS_REGION}.amazonaws.com/${APP}-web"
put_param ECR_URI "$ECR_URI"

# -----------------------------------------------------------------------------
log "IAM (rôle de l'instance EC2)"
ROLE="${APP}-web-ec2"
if ! aws iam get-role --role-name "$ROLE" >/dev/null 2>&1; then
  aws iam create-role --role-name "$ROLE" --assume-role-policy-document \
    '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ec2.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
  aws iam attach-role-policy --role-name "$ROLE" --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
  aws iam attach-role-policy --role-name "$ROLE" --policy-arn arn:aws:iam::aws:policy/AmazonEC2ContainerRegistryReadOnly
  aws iam create-instance-profile --instance-profile-name "$ROLE" >/dev/null
  aws iam add-role-to-instance-profile --instance-profile-name "$ROLE" --role-name "$ROLE"
fi
# Sauvegarde nocturne : instantanés manuels « kaza-auto-* » uniquement.
aws iam put-role-policy --role-name "$ROLE" --policy-name ${APP}-db-snapshots \n  --policy-document "file://$(dirname "$0")/iam-db-snapshots.json"
aws iam put-role-policy --role-name "$ROLE" --policy-name ${APP}-app --policy-document "$(cat <<JSON
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": ["s3:GetObject","s3:PutObject","s3:DeleteObject"],
      "Resource": [ "arn:aws:s3:::${BUCKET}/avatars/*", "arn:aws:s3:::${BUCKET}/property-photos/*",
                    "arn:aws:s3:::${BUCKET}/property-videos/*",
                    "arn:aws:s3:::${BUCKET}/identity-documents/*", "arn:aws:s3:::${BUCKET}/contracts/*" ] },
    { "Effect": "Allow", "Action": ["bedrock-mantle:*", "bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
      "Resource": "*" },
    { "Effect": "Allow", "Action": "s3:GetObject",
      "Resource": [ "arn:aws:s3:::${BUCKET}/deploy/*", "arn:aws:s3:::${BUCKET}/build/*" ] },
    { "Effect": "Allow", "Action": ["cognito-idp:AdminCreateUser","cognito-idp:AdminDeleteUser","cognito-idp:AdminSetUserPassword",
                                    "cognito-idp:AdminDisableUser","cognito-idp:AdminEnableUser","cognito-idp:AdminUserGlobalSignOut",
                                    "cognito-idp:AdminUpdateUserAttributes","cognito-idp:AdminGetUser"],
      "Resource": "arn:aws:cognito-idp:${AWS_REGION}:${ACCOUNT_ID}:userpool/${POOL_ID}" },
    { "Effect": "Allow", "Action": ["ssm:GetParametersByPath","ssm:GetParameter","ssm:GetParameters"], "Resource": "arn:aws:ssm:${AWS_REGION}:${ACCOUNT_ID}:parameter${SSM_PREFIX}*" }
  ]
}
JSON
)"

# -----------------------------------------------------------------------------
log "EC2"
INSTANCE_ID="$(aws ec2 describe-instances --filters "Name=tag:Name,Values=${APP}-web" "Name=instance-state-name,Values=pending,running,stopped" --query 'Reservations[0].Instances[0].InstanceId' --output text)"
if [ "$INSTANCE_ID" = "None" ]; then
  AMI="$(aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64 --query Parameter.Value --output text)"
  sleep 10 # propagation du profil d'instance IAM
  INSTANCE_ID="$(aws ec2 run-instances --image-id "$AMI" --instance-type t3.small \
    --subnet-id "$FIRST_SUBNET" --security-group-ids "$WEB_SG" \
    --iam-instance-profile Name="$ROLE" \
    --metadata-options HttpTokens=required,HttpEndpoint=enabled,HttpPutResponseHopLimit=2 \
    --block-device-mappings 'DeviceName=/dev/xvda,Ebs={VolumeSize=30,VolumeType=gp3,Encrypted=true}' \
    --user-data "file://$(dirname "$0")/ec2-user-data.sh" \
    --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=${APP}-web},{Key=Project,Value=${APP}}]" \
    --query 'Instances[0].InstanceId' --output text)"
  aws ec2 wait instance-running --instance-ids "$INSTANCE_ID"
fi
EIP_ALLOC="$(aws ec2 describe-addresses --filters "Name=tag:Name,Values=${APP}-web" --query 'Addresses[0].AllocationId' --output text)"
if [ "$EIP_ALLOC" = "None" ]; then
  EIP_ALLOC="$(aws ec2 allocate-address --domain vpc --tag-specifications "ResourceType=elastic-ip,Tags=[{Key=Name,Value=${APP}-web}]" --query AllocationId --output text)"
fi
aws ec2 associate-address --instance-id "$INSTANCE_ID" --allocation-id "$EIP_ALLOC" >/dev/null
PUBLIC_IP="$(aws ec2 describe-addresses --allocation-ids "$EIP_ALLOC" --query 'Addresses[0].PublicIp' --output text)"
SITE_HOST="${APP}.$(echo "$PUBLIC_IP" | tr '.' '-').sslip.io"
[ -n "$(get_param SITE_HOST)" ] || put_param SITE_HOST "$SITE_HOST"
put_param INSTANCE_ID "$INSTANCE_ID"
echo "instance=$INSTANCE_ID ip=$PUBLIC_IP site=https://$(get_param SITE_HOST)"

# -----------------------------------------------------------------------------
log "Secrets applicatifs (générés une seule fois)"
[ -n "$(get_param CRON_SECRET)" ] || put_param CRON_SECRET "$(openssl rand -hex 32)" SecureString
[ -n "$(get_param OTP_SECRET)" ]  || put_param OTP_SECRET  "$(openssl rand -hex 32)" SecureString

# -----------------------------------------------------------------------------
log "GitHub Actions (OIDC)"
OIDC_ARN="arn:aws:iam::${ACCOUNT_ID}:oidc-provider/token.actions.githubusercontent.com"
aws iam get-open-id-connect-provider --open-id-connect-provider-arn "$OIDC_ARN" >/dev/null 2>&1 || \
  aws iam create-open-id-connect-provider --url https://token.actions.githubusercontent.com \
    --client-id-list sts.amazonaws.com >/dev/null
GH_ROLE="${APP}-github-deploy"
TRUST="$(cat <<JSON
{
  "Version": "2012-10-17",
  "Statement": [ {
    "Effect": "Allow",
    "Principal": { "Federated": "${OIDC_ARN}" },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": { "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
                        "token.actions.githubusercontent.com:sub": "repo:${GITHUB_REPO}:environment:production" }
    }
  } ]
}
JSON
)"
if aws iam get-role --role-name "$GH_ROLE" >/dev/null 2>&1; then
  aws iam update-assume-role-policy --role-name "$GH_ROLE" --policy-document "$TRUST"
else
  aws iam create-role --role-name "$GH_ROLE" --assume-role-policy-document "$TRUST" >/dev/null
fi
aws iam put-role-policy --role-name "$GH_ROLE" --policy-name ${APP}-deploy --policy-document "$(cat <<JSON
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": "ecr:GetAuthorizationToken", "Resource": "*" },
    { "Effect": "Allow", "Action": ["ecr:BatchCheckLayerAvailability","ecr:InitiateLayerUpload","ecr:UploadLayerPart","ecr:CompleteLayerUpload","ecr:PutImage","ecr:BatchGetImage"],
      "Resource": "arn:aws:ecr:${AWS_REGION}:${ACCOUNT_ID}:repository/${APP}-web" },
    { "Effect": "Allow", "Action": "ssm:SendCommand",
      "Resource": [ "arn:aws:ec2:${AWS_REGION}:${ACCOUNT_ID}:instance/${INSTANCE_ID}", "arn:aws:ssm:${AWS_REGION}::document/AWS-RunShellScript" ] },
    { "Effect": "Allow", "Action": ["ssm:GetCommandInvocation","ssm:ListCommandInvocations"], "Resource": "*" },
    { "Effect": "Allow", "Action": "ssm:GetParameter",
      "Resource": [ "arn:aws:ssm:${AWS_REGION}:${ACCOUNT_ID}:parameter${SSM_PREFIX}/ECR_URI", "arn:aws:ssm:${AWS_REGION}:${ACCOUNT_ID}:parameter${SSM_PREFIX}/INSTANCE_ID",
                    "arn:aws:ssm:${AWS_REGION}:${ACCOUNT_ID}:parameter${SSM_PREFIX}/SITE_HOST", "arn:aws:ssm:${AWS_REGION}:${ACCOUNT_ID}:parameter${SSM_PREFIX}/S3_BUCKET" ] },
    { "Effect": "Allow", "Action": "s3:PutObject", "Resource": "arn:aws:s3:::${BUCKET}/deploy/*" }
  ]
}
JSON
)"
echo "role GitHub : arn:aws:iam::${ACCOUNT_ID}:role/${GH_ROLE}"

log "Terminé."
