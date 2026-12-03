#!/usr/bin/env bash
# =============================================================================
# Déploiement sur l'instance EC2 (exécuté via SSM, en root, depuis /opt/kaza).
#   KAZA_IMAGE=<ecr>/kaza-web:<tag> ./deploy.sh
# 1. génère .env depuis SSM Parameter Store (/kaza/prod/*)
# 2. applique les migrations SQL (psql, TLS vérifié)
# 3. tire l'image et redémarre les conteneurs
# 4. installe la crontab des tâches planifiées (dont la sonde d'exploitation)
# =============================================================================
set -euo pipefail
cd /opt/kaza

: "${KAZA_IMAGE:?KAZA_IMAGE manquant}"
REGION="${AWS_REGION:-eu-north-1}"
PREFIX="/kaza/prod"

# 1. Variables d'environnement (secrets compris) → .env (lisible par root seul)
umask 077
aws ssm get-parameters-by-path --region "$REGION" --path "$PREFIX" --with-decryption \
  --query 'Parameters[].[Name,Value]' --output text |
  while IFS=$'\t' read -r name value; do
    key="${name##*/}"
    case "$key" in DB_PASSWORD|INSTANCE_ID|ECR_URI|REDIRECT_HOSTS_UNUSED) continue ;; esac
    # Valeur entre apostrophes : littérale pour Docker Compose (pas
    # d'interpolation de « $ »). Une apostrophe dans un secret est refusée.
    case "$value" in *\'*) echo "Valeur invalide pour $key (apostrophe)" >&2; exit 1 ;; esac
    printf "%s='%s'\n" "$key" "$value"
  done > .env.tmp
{
  echo "AWS_REGION='$REGION'"
  echo "NODE_ENV='production'"
} >> .env.tmp
mv .env.tmp .env
# Valeur d'une clé du .env (vide si absente : ne doit pas arrêter le script).
envval() { { grep "^$1=" .env || true; } | head -1 | cut -d= -f2- | sed "s/^'//; s/'\$//"; }
SITE_HOST="$(envval SITE_HOST)"
grep -q '^NEXT_PUBLIC_SITE_URL=' .env || echo "NEXT_PUBLIC_SITE_URL='https://${SITE_HOST}'" >> .env
grep -q '^NEXT_PUBLIC_APP_URL=' .env  || echo "NEXT_PUBLIC_APP_URL='https://${SITE_HOST}'" >> .env
umask 022

# 1b. Configuration Caddy : site principal + redirections permanentes
#     (www.<domaine> et anciennes adresses listées dans REDIRECT_HOSTS).
REDIRECT_HOSTS="$(envval REDIRECT_HOSTS)"
{
  sed -n '1,/^}$/p' Caddyfile.site
  for h in $REDIRECT_HOSTS; do
    printf '
%s {
	redir https://{$SITE_HOST}{uri} permanent
}
' "$h"
  done
} > Caddyfile

# 2. Image : présente (ou récupérée) AVANT toute migration. Sans image, on
#    s'arrête ici : la base n'est pas migrée pour une version qui ne démarrera pas.
export KAZA_IMAGE SITE_HOST
if docker image inspect "$KAZA_IMAGE" >/dev/null 2>&1; then
  echo "Image déjà présente localement : $KAZA_IMAGE"
else
  ECR_HOST="${KAZA_IMAGE%%/*}"
  aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "$ECR_HOST" >/dev/null
  docker compose pull app
  docker image inspect "$KAZA_IMAGE" >/dev/null 2>&1 || { echo "ERREUR : image $KAZA_IMAGE introuvable" >&2; exit 1; }
fi

# 3. Migrations
DATABASE_URL="$(envval DATABASE_URL)"
DATABASE_URL="${DATABASE_URL}?sslmode=verify-full&sslrootcert=/opt/kaza/rds-ca.pem" \
  bash ./infra/aws/migrate.sh

# 4. Conteneurs. Les journaux du conteneur sont perdus quand il est recréé :
#    on les archive d'abord (/var/log/kaza/app, root seul, 14 jours).
mkdir -p /var/log/kaza/app && chmod 700 /var/log/kaza /var/log/kaza/app
if docker inspect kaza-app-1 >/dev/null 2>&1; then
  ARCHIVE="/var/log/kaza/app/app-before-deploy-$(date -u +%Y%m%dT%H%M%SZ).log.gz"
  docker logs --timestamps kaza-app-1 2>&1 | gzip > "$ARCHIVE" || true
  chmod 600 "$ARCHIVE" 2>/dev/null || true
fi
find /var/log/kaza/app -name 'app-*.log.gz' -mtime +14 -delete 2>/dev/null || true
docker compose up -d --remove-orphans
# Caddy ne relit pas son fichier tout seul : on recharge la configuration
# (en-têtes de sécurité, redirections) sans couper les connexions.
docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 || true
docker image prune -af --filter "until=168h" >/dev/null || true

# 4. Tâches planifiées : appel local direct au conteneur (hors Caddy, qui
#    bloque /api/cron/* depuis Internet). Le secret reste dans l'environnement
#    du conteneur, il n'est écrit nulle part ailleurs.
# « docker exec » direct sur le conteneur : « docker compose exec » exige la
# variable KAZA_IMAGE, absente de l'environnement de cron (les tâches
# échouaient toutes en silence).
cat > /etc/cron.d/kaza <<'CRON'
SHELL=/bin/bash
0 2 * * *  root docker exec kaza-app-1 node -e "fetch('http://127.0.0.1:3000/api/cron/end-leases',{headers:{Authorization:'Bearer '+process.env.CRON_SECRET}}).then(r=>console.log(new Date().toISOString(),'end-leases',r.status))" >> /var/log/kaza-cron.log 2>&1
30 2 * * * root docker exec kaza-app-1 node -e "fetch('http://127.0.0.1:3000/api/cron/release-escrow',{headers:{Authorization:'Bearer '+process.env.CRON_SECRET}}).then(r=>console.log(new Date().toISOString(),'release-escrow',r.status))" >> /var/log/kaza-cron.log 2>&1
0 6 1 * *  root docker exec kaza-app-1 node -e "fetch('http://127.0.0.1:3000/api/cron/roommate-rent',{headers:{Authorization:'Bearer '+process.env.CRON_SECRET}}).then(r=>console.log(new Date().toISOString(),'roommate-rent',r.status))" >> /var/log/kaza-cron.log 2>&1
0 7 * * *  root docker exec kaza-app-1 node -e "fetch('http://127.0.0.1:3000/api/cron/listing-freshness',{headers:{Authorization:'Bearer '+process.env.CRON_SECRET}}).then(r=>console.log(new Date().toISOString(),'listing-freshness',r.status))" >> /var/log/kaza-cron.log 2>&1
30 7 * * * root docker exec kaza-app-1 node -e "fetch('http://127.0.0.1:3000/api/cron/search-alerts',{headers:{Authorization:'Bearer '+process.env.CRON_SECRET}}).then(r=>console.log(new Date().toISOString(),'search-alerts',r.status))" >> /var/log/kaza-cron.log 2>&1
*/15 * * * * root docker exec kaza-app-1 node -e "fetch('http://127.0.0.1:3000/api/cron/listing-enrich',{headers:{Authorization:'Bearer '+process.env.CRON_SECRET}}).then(r=>console.log(new Date().toISOString(),'listing-enrich',r.status))" >> /var/log/kaza-cron.log 2>&1
# Sauvegarde de la base : instantané chaque nuit à 1 h UTC, 7 jours conservés.
0 1 * * *  root bash /opt/kaza/backup-snapshot.sh >> /var/log/kaza-backup.log 2>&1
# Observabilité : sonde du serveur + surveillance (5 min), test de restauration (dimanche).
*/5 * * * * root bash /opt/kaza/ops-check.sh >/dev/null 2>> /var/log/kaza-ops.log
40 3 * * 0 root bash /opt/kaza/restore-test.sh >> /var/log/kaza-restore-test.log 2>&1
CRON
chmod 644 /etc/cron.d/kaza

# Vérification
for i in $(seq 1 30); do
  if docker compose exec -T app node -e "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"; then
    echo "Déploiement OK : https://${SITE_HOST}"
    exit 0
  fi
  sleep 3
done
docker compose logs --tail 80 app
echo "L'application ne répond pas." >&2
exit 1
