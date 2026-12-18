#!/usr/bin/env bash
set -euo pipefail
export COMPOSE_PROJECT_NAME=cocoscheck$$ READ_PORT=13301 TRADE_PORT=13302 COMPOSE_PROFILES=sim
trap 'docker compose down -v' EXIT
if [[ ${1:-} == --neon ]]; then
  # Read once before launching Docker so the URL stays out of argv and env.
  IFS= read -r -s -p "Neon source URL: " origin
  printf '\n'
  docker compose build migrate
  docker compose up -d --wait db
  printf '%s' "$origin" | docker compose run --no-deps --rm -T -e SEED=neon migrate
  unset origin
  docker compose up -d --no-build
else
  docker compose up -d --build
fi
node test/regression.mjs
docker compose run --no-deps --rm -T trading node --input-type=module < test/jwt.mjs
docker compose logs --no-log-prefix --no-color trading simulator execution | node test/trace.mjs
# Force event ordering without a background worker consuming the test reports.
docker compose stop simulator execution
docker compose run --no-deps --rm -T trading node --input-type=module < test/recovery.mjs
# Test real Redis TTLs, refresh on expiration and fallback during an outage.
redis() { docker compose exec -T cache redis-cli --raw "$@"; }
quote() { curl -fsS --max-time 8 "http://127.0.0.1:$READ_PORT/api/v1/quotes/PAMP"; }
quote > /dev/null
ttl=$(redis TTL quote:PAMP)
[[ $ttl -ge 0 && $ttl -le 5 ]]
ttl=$(redis TTL search:ypf)
[[ $ttl -gt 0 && $ttl -le 65 ]]
redis PEXPIRE quote:PAMP 1 > /dev/null
sleep 0.1
[[ $(redis EXISTS quote:PAMP) == 0 ]]
expected=$(quote)
[[ $(redis EXISTS quote:PAMP) == 1 ]]
docker compose stop cache
[[ $(quote) == "$expected" ]]
echo 'PASS · Redis TTLs, expiration, refresh and fallback to PostgreSQL'
