#!/bin/sh
# Apply one D1 migration file to Postgres with the same type conversions as scripts/pg-schema.mjs.
#   scripts/pg-migrate.sh migrations/0009_x.sql "$DATABASE_URL"
perl -pe 's/\bINTEGER PRIMARY KEY AUTOINCREMENT\b/BIGSERIAL PRIMARY KEY/g; s/\bINTEGER\b/BIGINT/g; s/\bREAL\b/DOUBLE PRECISION/g; s/^(\s*)by TEXT/$1"by" TEXT/' "$1" | psql "$2" -q -v ON_ERROR_STOP=1
