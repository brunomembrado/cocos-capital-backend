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
docker compose exec -T db psql -U postgres cocos -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
 IF audit()<>0 THEN RAISE EXCEPTION 'ledger drift'; END IF;
 IF EXISTS(SELECT 1 FROM ledger WHERE delta+counterparty<>0) THEN RAISE EXCEPTION 'unbalanced'; END IF;
 BEGIN DELETE FROM ledger; RAISE EXCEPTION 'not immutable';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'append only' THEN RAISE; END IF; END;
END $$;
SQL
docker compose exec -T db psql -U postgres cocos -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
DO $$ DECLARE oid int;
BEGIN
 BEGIN
   PERFORM submit_command(1,1,'deposit','{"ticker":"PAMP","type":"MARKET","side":"CASH_IN","size":1}',NULL,'req','tr');
   RAISE EXCEPTION 'forbidden side';
 EXCEPTION WHEN SQLSTATE 'P0422' THEN NULL;
 END;
 DELETE FROM worker_health WHERE name='simulate';
 BEGIN
   PERFORM submit_command(1,2,'offline','{"ticker":"PAMP","type":"MARKET","side":"BUY","size":1}',NULL,'req','tr');
   RAISE EXCEPTION 'reserved while simulator offline';
 EXCEPTION WHEN SQLSTATE 'P0503' THEN NULL;
 END;
 IF submit_command(1,2,'correlated-order','{"ticker":"PAMP","type":"MARKET","side":"BUY","size":4}',NULL,'req','tr')->>'status'<>'PENDING'
 THEN RAISE EXCEPTION 'historical retry failed'; END IF;
 oid:=(trade(1,2,'lost','{"ticker":"PAMP","size":2,"type":"LIMIT","side":"BUY","price":"1000"}',null)->>'id')::int;
 UPDATE orders SET updated=now()-interval '1 minute' WHERE id=oid;
 PERFORM audit();
 IF (SELECT status FROM orders WHERE id=oid)<>'IN_DOUBT' OR (portfolio(1,2)->>'reserved')::numeric<>2000 THEN RAISE EXCEPTION 'lost reservation'; END IF;
 INSERT INTO reports VALUES('late',oid,2,900);
 PERFORM reconcile(oid);
 PERFORM reconcile(oid);
 IF (SELECT count(*) FROM fills WHERE orderid=oid)<>1 OR (portfolio(1,2)->>'reserved')::numeric<>0 OR audit()<>0 THEN RAISE EXCEPTION 'failed reconciliation'; END IF;
END $$;
ROLLBACK;
SQL

docker compose exec -T db psql -U postgres cocos -v ON_ERROR_STOP=1 < test/cancel-race.sql
echo 'PASS · late partial fill during cancellation'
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
