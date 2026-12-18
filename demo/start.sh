#!/bin/bash
set -euo pipefail
: "${DEMO_WRITE_KEY:?Set a strong demo key in the hosting environment}"
export PGHOST=127.0.0.1 PGUSER=postgres PGDATABASE=cocos CACHE_HOST=127.0.0.1 MODE=local NODE_ENV=development
export PGDATA=/tmp/cocos-sandbox-postgres
export PATH="/usr/lib/postgresql/17/bin:$PATH"
if [[ ! -f "$PGDATA/PG_VERSION" ]]; then
  initdb --username=postgres --auth=trust --no-locale >/dev/null
fi
pg_ctl -w -o "-h 127.0.0.1 -k /tmp -c shared_buffers=24MB -c max_connections=30" start
redis-server --bind 127.0.0.1 --save "" --appendonly no --maxmemory 16mb &
createdb "$PGDATABASE" || psql -d "$PGDATABASE" -Atc 'select 1' >/dev/null
SEED=demo node db/migrate.cjs
ROLE=read API_BIND=127.0.0.1 API_PORT=3000 node dist/main.js &
ROLE=trading API_BIND=127.0.0.1 API_PORT=3001 node dist/main.js &
ROLE=execution node dist/main.js &
ROLE=venue VENUE_BIND=127.0.0.1 node dist/main.js &
ROLE=simulator node dist/main.js &
DEMO_READ_URL=http://127.0.0.1:3000 DEMO_WRITE_URL=http://127.0.0.1:3001 node demo/server.mjs &
trap 'jobs -pr | xargs -r kill; pg_ctl -m fast -w stop' TERM INT
wait -n
exit 1
