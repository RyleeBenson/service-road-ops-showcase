#!/bin/sh
# A local Postgres for local runs and recordings that survives restarts and temp-folder clean-ups.
# (The first local database lived in a temp folder; macOS cleaned files out of it and it stopped taking connections.)
#   scripts/local-db.sh start    make it if missing, start it, build the schema, add the demo company and its owner
#   scripts/local-db.sh stop
#   scripts/local-db.sh status
# Local trust sign-in on 127.0.0.1 only: there is no password and nothing secret in here.
set -e
export LC_ALL="${LC_ALL:-en_US.UTF-8}"   # Postgres on macOS refuses to start without a valid locale
cd "$(dirname "$0")/.."
DIR="${SR_PG_DIR:-$HOME/Library/Application Support/ServiceRoadOps/pg16}"
PORT="${SR_PG_PORT:-54330}"
BIN="${SR_PG_BIN:-/opt/homebrew/opt/postgresql@16/bin}"
MAIN="postgres://srops@127.0.0.1:$PORT/pilot"
DEMO="postgres://srops@127.0.0.1:$PORT/demo_local"
PSQL="$BIN/psql -X -q -v ON_ERROR_STOP=1"

case "${1:-start}" in
  stop) "$BIN/pg_ctl" -D "$DIR" stop -m fast; exit 0 ;;
  status) "$BIN/pg_ctl" -D "$DIR" status; exit 0 ;;
  start) ;;
  *) echo "usage: scripts/local-db.sh start|stop|status"; exit 1 ;;
esac

if [ ! -f "$DIR/PG_VERSION" ]; then
  mkdir -p "$DIR"
  "$BIN/initdb" -D "$DIR" -U srops --auth=trust -E UTF8 --locale=en_US.UTF-8 >/dev/null
  echo "Made a new local database in $DIR"
fi
if ! "$BIN/pg_ctl" -D "$DIR" status >/dev/null 2>&1; then
  "$BIN/pg_ctl" -D "$DIR" -o "-p $PORT -c listen_addresses=127.0.0.1 -k /tmp" -l "$DIR/server.log" -w start >/dev/null
fi

for db in pilot demo_local; do
  if ! $PSQL "postgres://srops@127.0.0.1:$PORT/postgres" -tAc "SELECT 1 FROM pg_database WHERE datname='$db'" | grep -q 1; then
    "$BIN/createdb" -h 127.0.0.1 -p "$PORT" -U srops "$db"
    node scripts/pg-schema.mjs | $PSQL "postgres://srops@127.0.0.1:$PORT/$db" >/dev/null
    echo "Built the schema in $db"
  fi
done

# Public facility list (Petrinex): the sample company picks its sites, with GPS, from it. Without it Suggest has no drive times.
if [ "$($PSQL "$DEMO" -tAc 'SELECT COUNT(*) FROM facilities')" = "0" ]; then
  for f in data/facilities-*.sql; do sed 's/^INSERT OR REPLACE INTO/INSERT INTO/' "$f" | $PSQL "$DEMO" >/dev/null; done
  echo "Loaded $($PSQL "$DEMO" -tAc 'SELECT COUNT(*) FROM facilities') facilities into demo_local"
fi

# Control plane: the fictional demo company (dates roll to today, no sample labels) and a test owner for it.
NOW=$(date -u +%Y-%m-%dT%H:%M:%SZ)
$PSQL "$MAIN" <<SQL
INSERT INTO companies (id, name, db_binding, settings, created_at) VALUES ('demo', 'Northbound Field Services', 'DEMO', '{"presentation":true}', '$NOW') ON CONFLICT (id) DO NOTHING;
INSERT INTO users (id, email, name, company, phone, role, created_at, is_test) VALUES ('demo-owner', 'owner@demo.serviceroad.invalid', 'Morgan Reid', 'Northbound Field Services', '', 'sales', '$NOW', 1) ON CONFLICT (id) DO NOTHING;
INSERT INTO memberships (user_id, company_id, role, created_at) SELECT 'demo-owner', 'demo', 'owner', '$NOW' WHERE NOT EXISTS (SELECT 1 FROM memberships WHERE user_id='demo-owner' AND company_id='demo');
SQL

echo "Local database is up on port $PORT."
echo "DATABASE_URL=$MAIN"
echo "DEMO_DATABASE_URL=$DEMO"
