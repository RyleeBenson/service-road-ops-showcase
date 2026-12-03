#!/bin/sh
# One command for a writable local Northbound to record against: starts the local database (scripts/local-db.sh)
# and the app on http://localhost:8793 with the nightly jobs off. Build first: npm run build && npm run build:server.
cd "$(dirname "$0")/.."
scripts/local-db.sh start >/dev/null || exit 1
PGPORT="${SR_PG_PORT:-54330}"
RUN_CRONS=0 PORT="${PORT:-8793}" DATABASE_URL="postgres://srops@127.0.0.1:$PGPORT/pilot" DEMO_DATABASE_URL="postgres://srops@127.0.0.1:$PGPORT/demo_local" exec scripts/run-node-local.sh
