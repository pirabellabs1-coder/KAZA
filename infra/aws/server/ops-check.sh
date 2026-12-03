#!/usr/bin/env bash
# =============================================================================
# Sonde d'exploitation (toutes les 5 min, cron root, voir deploy.sh).
#
# 1. Mesure le serveur : disque, mémoire, swap, charge, santé des conteneurs,
#    date du dernier instantané RDS disponible, résultat du dernier test de
#    restauration (/var/lib/kaza-ops/restore-test.status).
# 2. Envoie ces mesures à la tâche de surveillance de l'application
#    (POST /api/cron/ops-watchdog, appel local au conteneur, jeton CRON_SECRET
#    lu dans l'environnement du conteneur : il n'est écrit nulle part ici).
# 3. Une fois par jour, archive les journaux de l'application des dernières
#    24 h dans /var/log/kaza/app (14 jours conservés, root seul).
#
# Si l'application ne répond pas, l'échec est noté dans /var/log/kaza-ops.log
# (une sonde externe reste nécessaire pour être prévenu d'une panne complète
# du serveur : voir docs/ops/observabilite.md).
# =============================================================================
set -uo pipefail
export AWS_REGION="${AWS_REGION:-eu-north-1}" AWS_PAGER=""
DB="${DB_INSTANCE:-kaza-db}"
STATE=/var/lib/kaza-ops
LOGDIR=/var/log/kaza/app
mkdir -p "$STATE" "$LOGDIR"
chmod 700 "$STATE" /var/log/kaza "$LOGDIR" 2>/dev/null || true
now() { date -u +%FT%TZ; }

disk="$(df --output=pcent / | tail -1 | tr -dc '0-9')"
mem_avail="$(free -m | awk '/^Mem:/ {print $7}')"
swap_used="$(free -m | awk '/^Swap:/ {print $3}')"
load1="$(cut -d' ' -f1 /proc/loadavg)"
app_health="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' kaza-app-1 2>/dev/null || echo absent)"
proxy_running="$(docker inspect -f '{{.State.Running}}' kaza-caddy-1 2>/dev/null || echo false)"
# healthy → true ; démarrage en cours ou pas de healthcheck → inconnu (null) ;
# unhealthy ou conteneur absent → false.
case "$app_health" in
  healthy) app_ok=true ;;
  starting|none) app_ok=null ;;
  *) app_ok=false ;;
esac

# Dernier instantané disponible (manuel ou automatique), mis en cache 30 min.
backup_cache="$STATE/backup_last_at"
if [ ! -s "$backup_cache" ] || [ -n "$(find "$backup_cache" -mmin +30 2>/dev/null)" ]; then
  last="$(timeout 30 aws rds describe-db-snapshots --db-instance-identifier "$DB" \
    --query "max_by(DBSnapshots[?Status=='available'], &SnapshotCreateTime).SnapshotCreateTime" \
    --output text 2>/dev/null | tr -d '\r')"
  if [ -n "$last" ] && [ "$last" != "None" ]; then echo "$last" > "$backup_cache"; fi
fi
backup_last="$(cat "$backup_cache" 2>/dev/null || true)"

restore_at=""; restore_ok=""
if [ -s "$STATE/restore-test.status" ]; then
  read -r restore_at restore_res < "$STATE/restore-test.status" || true
  [ "${restore_res:-}" = "ok" ] && restore_ok=true || restore_ok=false
fi

q() { [ -n "$1" ] && printf '"%s"' "$1" || printf 'null'; }
n() { [ -n "$1" ] && printf '%s' "$1" || printf 'null'; }
body="{\"disk_used_pct\":$(n "$disk"),\"mem_available_mb\":$(n "$mem_avail"),\"swap_used_mb\":$(n "$swap_used"),\"load1\":$(n "$load1"),\"app_healthy\":$app_ok,\"proxy_running\":$(n "$proxy_running"),\"backup_last_at\":$(q "$backup_last"),\"restore_test_at\":$(q "$restore_at"),\"restore_test_ok\":$(n "$restore_ok")}"

if out="$(timeout 60 docker exec -e OPS_BODY="$body" kaza-app-1 node -e "fetch('http://127.0.0.1:3000/api/cron/ops-watchdog',{method:'POST',headers:{Authorization:'Bearer '+process.env.CRON_SECRET,'content-type':'application/json'},body:process.env.OPS_BODY}).then(async r=>{console.log(r.status);process.exit(r.ok?0:1)}).catch(e=>{console.log('erreur',e.message);process.exit(1)})" 2>&1)"; then
  echo 0 > "$STATE/watchdog_failures"
else
  fails=$(( $(cat "$STATE/watchdog_failures" 2>/dev/null || echo 0) + 1 ))
  echo "$fails" > "$STATE/watchdog_failures"
  echo "$(now) surveillance injoignable ($fails fois de suite) : ${out:0:200} | app=$app_health disque=${disk}% mem=${mem_avail}Mo" >> /var/log/kaza-ops.log
fi

# Archive quotidienne des journaux de l'application (perdus sinon au prochain
# déploiement, qui recrée le conteneur).
today="$(date -u +%Y%m%d)"
if [ ! -f "$LOGDIR/app-daily-$today.log.gz" ] && docker inspect kaza-app-1 >/dev/null 2>&1; then
  tmp="$LOGDIR/.app-daily-$today.tmp"
  # Pas d'archive vide : on ne garde le fichier que si docker logs a réussi.
  if (umask 077; docker logs --timestamps --since 24h kaza-app-1 2>&1 | gzip > "$tmp") && [ "$(gzip -dc "$tmp" | head -c1 | wc -c)" -gt 0 ]; then
    mv -f "$tmp" "$LOGDIR/app-daily-$today.log.gz"
  else
    rm -f "$tmp"
  fi
fi
find "$LOGDIR" -name 'app-*.log.gz' -mtime +14 -delete 2>/dev/null || true
exit 0
