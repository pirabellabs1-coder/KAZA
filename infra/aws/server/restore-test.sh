#!/usr/bin/env bash
# =============================================================================
# Test de restauration de la base (chaque dimanche à 03:40 UTC, cron root).
#
# Un instantané disponible ne prouve pas qu'on sait restaurer : ce script
#   1. exporte la base de production (pg_dump, TLS vérifié, session en lecture
#      seule) ;
#   2. la restaure dans une base JETABLE (conteneur PostGIS local, sans réseau
#      publié, mémoire bornée, image épinglée par empreinte) ;
#   3. compare : nombre de tables, de contraintes, de politiques RLS, d'index,
#      dernière migration, et nombre de lignes de chaque table (comptées en
#      production avant ET après l'export : seules les tables stables pendant
#      l'export doivent correspondre exactement) ; teste une requête PostGIS ;
#   4. supprime TOUT (conteneur, volume, export) quoi qu'il arrive.
# Résultat : /var/lib/kaza-ops/restore-test.status (« <date> ok|fail »), lu par
# la sonde (ops-check.sh) puis par la surveillance. Journal :
# /var/log/kaza-restore-test.log. Ne modifie jamais la base de production.
#
# Le mot de passe de la base ne figure jamais dans les arguments d'un
# processus : il passe par l'environnement (docker exec -e PGPASSWORD, sans
# valeur, recopie la variable du script).
# =============================================================================
set -uo pipefail
cd /opt/kaza || exit 1
STATE=/var/lib/kaza-ops
mkdir -p "$STATE" && chmod 700 "$STATE"
NAME=kaza-restore-test
# postgis/postgis:17-3.5-alpine, épinglée (relevée le 03/12/2026 sur l'EC2).
IMAGE="${RESTORE_IMAGE:-postgis/postgis@sha256:894f570c0cf0664ed5576a8fd5d5bfb8fb1b19d592885b686c3a88c8bd90c41f}"
now() { date -u +%FT%TZ; }
log() { echo "$(now) $*"; }
cleanup() { docker rm -fv "$NAME" >/dev/null 2>&1 || true; }
finish() {
  local res="$1"
  cleanup
  echo "$(now) $res" > "$STATE/restore-test.status"
  log "résultat : $res"
  [ "$res" = ok ] && exit 0 || exit 1
}
trap cleanup EXIT

# --- Connexion à la production, par variables PG* --------------------------
URL="$(grep '^DATABASE_URL=' .env | head -1 | cut -d= -f2- | sed "s/^'//; s/'\$//; s/^\"//; s/\"\$//")"
[ -n "$URL" ] || { log "DATABASE_URL absente"; finish fail; }
rest="${URL#*://}"; rest="${rest%%\?*}"
creds="${rest%@*}"; hostpart="${rest##*@}"
# Décodage %XX (via sed sur l'entrée standard : rien n'apparaît dans les arguments).
urldecode() { printf '%b' "$(printf '%s' "$1" | sed 's/\\/\\\\/g; s/%/\\x/g')"; }
export PGUSER="$(urldecode "${creds%%:*}")"
export PGPASSWORD="$(urldecode "${creds#*:}")"
hostport="${hostpart%%/*}"
export PGDATABASE="$(urldecode "${hostpart#*/}")"
export PGHOST="${hostport%%:*}"
if [ "$hostport" != "$PGHOST" ]; then export PGPORT="${hostport##*:}"; else export PGPORT=5432; fi
export PGSSLMODE=verify-full PGSSLROOTCERT=/ca.pem
export PGOPTIONS="-c default_transaction_read_only=on"
[ -n "$PGHOST" ] && [ -n "$PGUSER" ] && [ -n "$PGDATABASE" ] || { log "DATABASE_URL illisible"; finish fail; }
unset URL rest creds
SRCENV=(-e PGHOST -e PGPORT -e PGUSER -e PGPASSWORD -e PGDATABASE -e PGSSLMODE -e PGSSLROOTCERT -e PGOPTIONS)

# --- Base jetable -----------------------------------------------------------
LOCALPW="$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')"
cleanup
# Image introuvable (registre injoignable) : aucun test n'a eu lieu, le statut
# n'est pas touché ; l'alerte « aucun test réussi depuis 8 jours » prend le
# relais si cela dure.
docker pull -q "$IMAGE" >/dev/null || { log "image indisponible : test non effectué"; exit 1; }
POSTGRES_PASSWORD="$LOCALPW" docker run -d --name "$NAME" --memory 512m --memory-swap 512m \
  -e POSTGRES_PASSWORD -e POSTGRES_DB=restore \
  -v /opt/kaza/rds-ca.pem:/ca.pem:ro "$IMAGE" \
  -c shared_buffers=32MB -c maintenance_work_mem=32MB \
  -c fsync=off -c synchronous_commit=off -c full_page_writes=off >/dev/null \
  || { log "conteneur non démarré"; finish fail; }
unset LOCALPW
# 127.0.0.1 : le serveur définitif (pas celui, temporaire, de l'initialisation).
ready=0
for _ in $(seq 1 60); do
  if docker exec "$NAME" pg_isready -h 127.0.0.1 -U postgres -d restore >/dev/null 2>&1; then ready=1; break; fi
  sleep 2
done
[ "$ready" = 1 ] || { log "base jetable pas prête après 120 s"; finish fail; }

psrc() { docker exec "${SRCENV[@]}" "$NAME" psql -X -At -v ON_ERROR_STOP=1 -c "$1"; }
pdst() { docker exec "$NAME" psql -U postgres -d restore -X -At -v ON_ERROR_STOP=1 -c "$1"; }

# Lignes de chaque table publique, en UNE requête (« table=n » par ligne).
COUNTS="SELECT table_name || '=' || (xpath('/row/n/text()',
          query_to_xml(format('SELECT count(*) AS n FROM public.%I', table_name), false, true, '')))[1]::text
          FROM information_schema.tables
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
           AND table_name <> 'spatial_ref_sys' -- fournie par PostGIS, varie selon sa version
         ORDER BY table_name"

before="$(psrc "$COUNTS")" || { log "comptage initial en échec (connexion à la production ?)"; finish fail; }
[ -n "$before" ] || { log "aucune table publique en production"; finish fail; }

log "export de la base (pg_dump)"
timeout 900 docker exec "${SRCENV[@]}" "$NAME" pg_dump -Fc --no-owner --no-privileges -f /tmp/kaza.dump \
  || { log "pg_dump en échec"; finish fail; }
after="$(psrc "$COUNTS")" || { log "comptage final en échec"; finish fail; }
log "taille de l'export : $(docker exec "$NAME" stat -c %s /tmp/kaza.dump) octets"

# Rôles référencés par les politiques RLS.
pdst "CREATE ROLE authenticated NOLOGIN; CREATE ROLE anon NOLOGIN;" >/dev/null || { log "rôles non créés"; finish fail; }
log "restauration (pg_restore)"
timeout 900 docker exec "$NAME" pg_restore -U postgres -d restore --no-owner --no-privileges --exit-on-error /tmp/kaza.dump \
  || { log "pg_restore en échec"; finish fail; }

fail=0
compare() { # libellé, requête
  local a b; a="$(psrc "$2" 2>&1)"; b="$(pdst "$2" 2>&1)"
  if [ "$a" = "$b" ]; then log "OK  $1 : $a"; else log "KO  $1 : production=$a restaurée=$b"; fail=1; fi
}
compare "tables" "SELECT count(*) FROM information_schema.tables WHERE table_schema IN ('public','auth') AND table_type='BASE TABLE'"
compare "contraintes" "SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public'"
compare "politiques RLS" "SELECT count(*) FROM pg_policies WHERE schemaname='public'"
compare "index" "SELECT count(*) FROM pg_indexes WHERE schemaname='public'"
compare "dernière migration" "SELECT max(name) FROM _migrations"

restored="$(pdst "$COUNTS")" || { log "comptage de la copie en échec"; finish fail; }
declare -A B A R
while IFS='=' read -r t c; do [ -n "$t" ] && B["$t"]="$c"; done <<< "$before"
while IFS='=' read -r t c; do [ -n "$t" ] && A["$t"]="$c"; done <<< "$after"
while IFS='=' read -r t c; do [ -n "$t" ] && R["$t"]="$c"; done <<< "$restored"
checked=0; moving=0
for t in "${!B[@]}"; do
  b="${B[$t]}"; a="${A[$t]:-}"; r="${R[$t]:-absente}"
  if [ "$b" != "$a" ]; then
    moving=$((moving + 1)); log "~   $t : a bougé pendant l'export ($b → $a), restaurée=$r"; continue
  fi
  checked=$((checked + 1))
  [ "$r" = "$b" ] || { log "KO  lignes $t : production=$b restaurée=$r"; fail=1; }
done
log "lignes : $checked tables identiques vérifiées, $moving en mouvement pendant l'export"
[ "$checked" -gt 0 ] || { log "KO  aucune table vérifiée"; fail=1; }

# PostGIS : les points des annonces se relisent.
if pdst "SELECT count(*) FROM public.properties WHERE location IS NOT NULL AND ST_X(location::geometry) IS NOT NULL" >/dev/null 2>&1; then
  log "OK  PostGIS (ST_X sur properties.location)"
else
  log "KO  PostGIS"; fail=1
fi

[ "$fail" = 0 ] && finish ok || finish fail
