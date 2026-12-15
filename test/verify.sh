#!/usr/bin/env bash
set -euo pipefail
export COMPOSE_PROJECT_NAME=cocoscheck$$ READ_PORT=13301 TRADE_PORT=13302 COMPOSE_PROFILES=sim
trap 'docker compose down -v' EXIT
docker compose up -d --build
pnpm e2e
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
