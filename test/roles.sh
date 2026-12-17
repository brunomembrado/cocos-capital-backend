#!/usr/bin/env bash
set -euo pipefail

# A fresh database, non-superuser migrator and six actual SCRAM connections.
container=$(docker run --rm --detach --publish 127.0.0.1::5432 \
  -e POSTGRES_PASSWORD=ephemeral postgres:17-alpine)
trap 'docker rm -f "$container" >/dev/null' EXIT
for attempt in {1..60}; do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 1
done
docker exec -i "$container" psql -v ON_ERROR_STOP=1 -U postgres <<'SQL'
CREATE ROLE migrator LOGIN CREATEROLE PASSWORD 'local-only';
CREATE DATABASE cocos_roles_test OWNER migrator;
SQL
export PGHOST=127.0.0.1 PGSSLMODE=disable PGUSER=migrator PGPASSWORD=local-only
export PGDATABASE=cocos_roles_test NODE_ENV=production SEED=demo
PGPORT=$(docker port "$container" 5432/tcp | cut -d: -f2)
export PGPORT
for role in READ TRADING EXECUTION SOCKET MARKET SIMULATOR; do
  export "APP_${role}_PASSWORD=$(openssl rand -hex 24)"
done

for invalid in "" "$APP_TRADING_PASSWORD"; do
  if APP_READ_PASSWORD="$invalid" node db/migrate.cjs 2>/dev/null; then
    echo "Missing or duplicate credential accepted" >&2
    exit 1
  fi
done
node db/migrate.cjs
# Re-run against the existing schema after rotating the read password.
APP_READ_PASSWORD=$(openssl rand -hex 24)
node db/migrate.cjs
node test/roles.cjs
unset APP_MARKET_PASSWORD APP_SIMULATOR_PASSWORD
node db/migrate.cjs
docker exec "$container" psql -v ON_ERROR_STOP=1 -U postgres -d cocos_roles_test -Atc \
  "select count(*) from pg_roles where rolname in ('cocos_market','cocos_simulator') and not rolcanlogin" | grep -qx 2
echo 'Optional service logins disabled'
