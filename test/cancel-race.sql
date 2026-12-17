-- Deterministic interleaving: the venue filled part of a limit before it
-- received the cancellation, but the report reached the ledger afterwards.
BEGIN;
DO $$
DECLARE
  oid int;
  before_cash numeric := (portfolio(1,2)->>'cash')::numeric;
BEGIN
  oid := (trade(1,2,'race-order','{"ticker":"PAMP","side":"BUY","type":"LIMIT","price":"1000","size":4}',null)->>'id')::int;
  INSERT INTO reports VALUES ('partial-before-cancel',oid,2,900);
  PERFORM trade(1,2,'race-cancel',NULL,oid);
  PERFORM reconcile(oid);
  IF (SELECT status FROM orders WHERE id=oid)<>'CANCEL_PENDING'
     OR (portfolio(1,2)->>'reserved')::numeric<>2000
     OR (portfolio(1,2)->>'cash')::numeric<>before_cash-1800 THEN
    RAISE EXCEPTION 'missing partial fill or incorrect reservation while cancelling';
  END IF;
  INSERT INTO reports VALUES ('cancel-confirmed',oid,0,900);
  PERFORM reconcile(oid);
  PERFORM reconcile(oid);
  IF (SELECT status FROM orders WHERE id=oid)<>'CANCELLED'
     OR (SELECT count(*) FROM fills WHERE orderid=oid)<>1
     OR (portfolio(1,2)->>'reserved')::numeric<>0
     OR (portfolio(1,2)->>'cash')::numeric<>before_cash-1800 OR audit()<>0 THEN
    RAISE EXCEPTION 'cancellation reversed an applied fill or retained its hold';
  END IF;
END $$;
ROLLBACK;
