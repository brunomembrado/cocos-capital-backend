#!/usr/bin/env bash
set -euo pipefail
container=$(docker run --rm --detach --publish 127.0.0.1::5432 -e POSTGRES_PASSWORD=ephemeral postgres:17-alpine)
trap 'docker rm -f "$container" >/dev/null' EXIT
for attempt in {1..60}; do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 1
done
PGPORT=$(docker port "$container" 5432/tcp | cut -d: -f2)
export PGPORT PGHOST=127.0.0.1 PGUSER=postgres PGPASSWORD=ephemeral PGDATABASE=postgres PGSSLMODE=disable
pnpm exec jest --runInBand --coverage "$@"
