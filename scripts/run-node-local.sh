#!/bin/sh
# Run the Azure (Node + Postgres) build locally. Secrets come from .dev.vars; nothing is printed.
cd "$(dirname "$0")/.."
set -a; . ./.dev.vars; set +a
export DATABASE_URL="${DATABASE_URL:-postgres://srops@127.0.0.1:54329/pilot}" PORT="${PORT:-8792}" APP_URL="http://localhost:${PORT:-8792}"
exec node dist/server.cjs
