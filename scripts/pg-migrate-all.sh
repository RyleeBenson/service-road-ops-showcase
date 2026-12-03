#!/bin/sh
# Apply one migration to a main database AND every company created by sign-up approval (each lives in its own
# schema, companies.db_binding = 'schema:co_…'). Run it once per database URL, like scripts/pg-migrate.sh.
#   scripts/pg-migrate-all.sh migrations/00xx_x.sql "$DATABASE_URL"
# The demo database has no sign-up companies, so plain scripts/pg-migrate.sh is enough there.
set -e
dir="$(dirname "$0")"
"$dir/pg-migrate.sh" "$1" "$2"
echo "main: $1"
for s in $(psql "$2" -Atc "SELECT substring(db_binding from 8) FROM companies WHERE db_binding LIKE 'schema:co\_%'"); do
  case "$s" in co_[a-z0-9_]*) ;; *) echo "skipping odd schema name: $s"; continue;; esac
  PGOPTIONS="-c search_path=$s" "$dir/pg-migrate.sh" "$1" "$2"
  echo "$s: $1"
done
