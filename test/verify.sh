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
