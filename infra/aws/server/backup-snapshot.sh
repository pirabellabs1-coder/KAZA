#!/usr/bin/env bash
# =============================================================================
# Sauvegarde quotidienne de la base (instantané manuel RDS), 7 jours conservés.
#
# Pourquoi : le plan gratuit AWS limite la sauvegarde automatique à 1 jour.
# Les instantanés manuels ne sont pas soumis à cette limite. Ce script en crée
# un par nuit (kaza-auto-AAAAMMJJ) et supprime ceux de plus de 7 jours.
# Il ne touche qu'aux instantanés dont le nom commence par « kaza-auto- ».
# Lancé par cron sur l'instance (voir deploy.sh). Journal : /var/log/kaza-backup.log
# =============================================================================
set -euo pipefail
export AWS_REGION="${AWS_REGION:-eu-north-1}" AWS_PAGER=""
DB="${DB_INSTANCE:-kaza-db}"
KEEP_DAYS="${KEEP_DAYS:-7}"
TODAY="$(date -u +%Y%m%d)"
NAME="kaza-auto-${TODAY}"

if aws rds describe-db-snapshots --db-snapshot-identifier "$NAME" >/dev/null 2>&1; then
  echo "$(date -u +%FT%TZ) $NAME existe déjà"
else
  aws rds create-db-snapshot --db-instance-identifier "$DB" --db-snapshot-identifier "$NAME" \
    --tags Key=app,Value=kaza Key=kind,Value=auto >/dev/null
  echo "$(date -u +%FT%TZ) $NAME demandé"
fi

LIMIT="$(date -u -d "-${KEEP_DAYS} days" +%Y%m%d)"
for snap in $(aws rds describe-db-snapshots --db-instance-identifier "$DB" --snapshot-type manual \
    --query "DBSnapshots[?starts_with(DBSnapshotIdentifier, 'kaza-auto-')].DBSnapshotIdentifier" --output text); do
  day="${snap#kaza-auto-}"
  if [[ "$day" =~ ^[0-9]{8}$ ]] && [ "$day" -lt "$LIMIT" ]; then
    aws rds delete-db-snapshot --db-snapshot-identifier "$snap" >/dev/null
    echo "$(date -u +%FT%TZ) $snap supprimé (plus de ${KEEP_DAYS} jours)"
  fi
done
