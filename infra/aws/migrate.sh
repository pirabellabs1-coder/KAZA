#!/usr/bin/env bash
# =============================================================================
# Applique les migrations SQL (supabase/migrations/*.sql) sur PostgreSQL.
#
# Usage :
#   DATABASE_URL=postgres://user:pass@host:5432/kaza ./infra/aws/migrate.sh
#   DATABASE_URL=... SEED=1 ./infra/aws/migrate.sh      # + données de démo
#
# - Chaque fichier est appliqué en transaction unique (avec son inscription
#   dans _migrations), sauf ceux qui contiennent `ALTER TYPE ... ADD VALUE`
#   suivi d'un usage de la valeur (00014a, 00053, 00054, 00064…), passés en
#   autocommit car Postgres l'interdit dans une même transaction.
# - Chaque fichier appliqué est tracé dans public._migrations : relancer le
#   script n'applique que les nouveaux fichiers.
# - Ordre : tri lexical du nom de fichier (les deux 00044_* passent dans
#   l'ordre alphabétique, ils sont indépendants).
# =============================================================================
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL manquant}"
DIR="$(cd "$(dirname "$0")/../../supabase" && pwd)"
PSQL=(psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -X -q)

# Le fichier 00000 crée la table de suivi : on l'applique toujours (idempotent).
"${PSQL[@]}" -f "$DIR/migrations/00000_aws_compat.sql"

for f in $(ls "$DIR"/migrations/*.sql | sort); do
  name="$(basename "$f")"
  [ "$name" = "00000_aws_compat.sql" ] && continue
  done_already=$("${PSQL[@]}" -tA -c "SELECT 1 FROM public._migrations WHERE name = '$name'")
  if [ "$done_already" = "1" ]; then
    continue
  fi
  echo "→ $name"
  if grep -qi "ADD VALUE" "$f"; then
    # ALTER TYPE ... ADD VALUE puis usage de la valeur : impossible dans une
    # même transaction → autocommit (fichiers idempotents : IF NOT EXISTS).
    "${PSQL[@]}" -f "$f"
    "${PSQL[@]}" -c "INSERT INTO public._migrations(name) VALUES ('$name')"
  else
    # Tout ou rien : un échec ne laisse jamais un fichier à moitié appliqué.
    "${PSQL[@]}" --single-transaction -f "$f" -c "INSERT INTO public._migrations(name) VALUES ('$name')"
  fi
done

if [ "${SEED:-0}" = "1" ]; then
  echo "→ seed.sql"
  "${PSQL[@]}" -f "$DIR/seed.sql"
fi

echo "Migrations à jour."
