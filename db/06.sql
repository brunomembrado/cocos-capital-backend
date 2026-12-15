CREATE TABLE reports(id text PRIMARY KEY,orderid int REFERENCES orders,qty int,price numeric,created timestamptz DEFAULT now(),applied timestamptz);
CREATE INDEX unapplied ON reports(created) WHERE applied IS NULL;
-- Venue and consumer commit independently. A zero quantity confirms cancellation.
CREATE FUNCTION simulate() RETURNS void LANGUAGE plpgsql AS $$
DECLARE o orders; px numeric; n int;
BEGIN
 SELECT * INTO o FROM orders WHERE version=2 AND status IN ('PENDING','NEW','PARTIALLY_FILLED','CANCEL_PENDING')
 AND updated<now()-interval '1 second' AND NOT EXISTS(SELECT FROM reports WHERE orderid=orders.id AND applied IS NULL)
 ORDER BY updated,id LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT close INTO px FROM quotes WHERE id=o.instrumentid;
 IF o.status='CANCEL_PENDING' THEN n:=0;
 ELSIF px IS NULL OR (o.side='BUY' AND px>o.price) OR (o.side='SELL' AND o.type='LIMIT' AND px<o.price) THEN
 UPDATE orders SET status=CASE WHEN status='PENDING' THEN 'NEW' ELSE status END,updated=now() WHERE id=o.id;
 RETURN;
 ELSE n:=CASE WHEN o.filled=0 THEN greatest(1,o.size/2) ELSE o.size-o.filled END;
 END IF;
 INSERT INTO reports VALUES('sim-'||o.id||'-'||o.filled,o.id,n,px);
END $$;
CREATE FUNCTION reconcile(target int DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r reports; o orders;
BEGIN
 SELECT * INTO r FROM reports WHERE applied IS NULL AND (target IS NULL OR orderid=target) ORDER BY created LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN; END IF;
 PERFORM 1 FROM users WHERE id=(SELECT userid FROM orders WHERE id=r.orderid) FOR UPDATE;
 SELECT * INTO STRICT o FROM orders WHERE id=r.orderid AND version=2 FOR UPDATE;
 IF r.qty=0 THEN
 UPDATE orders SET status='CANCELLED',updated=now() WHERE id=o.id AND status IN ('CANCEL_PENDING','IN_DOUBT');
 ELSE
 IF (o.side='BUY' AND r.price>o.price) OR (o.side='SELL' AND o.type='LIMIT' AND r.price<o.price) THEN RAISE EXCEPTION 'invalid venue price'; END IF;
 INSERT INTO fills(id,orderid,qty,price) VALUES(r.id,o.id,r.qty,r.price) ON CONFLICT DO NOTHING;
 IF o.status='CANCEL_PENDING' THEN UPDATE orders SET status='CANCEL_PENDING' WHERE id=o.id AND filled<size; END IF;
 END IF;
 UPDATE reports SET applied=now() WHERE id=r.id;
 SELECT * INTO o FROM orders WHERE id=r.orderid;
 PERFORM emit_order(o);
END $$;
CREATE FUNCTION audit() RETURNS bigint LANGUAGE plpgsql AS $$
BEGIN
 UPDATE orders SET status='IN_DOUBT' WHERE version=2 AND status='PENDING' AND updated<now()-interval '30 seconds';
 DELETE FROM tickets WHERE expires<now();
 DELETE FROM sockets WHERE expires<now();
 RETURN (SELECT count(*) FROM discrepancies)+(SELECT count(*) FROM reports r LEFT JOIN fills f ON f.id=r.id WHERE applied IS NOT NULL AND r.qty>0 AND (f.qty IS DISTINCT FROM r.qty OR f.price<>r.price));
END $$;
