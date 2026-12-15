CREATE TABLE fills(id text PRIMARY KEY,orderid int NOT NULL REFERENCES orders,qty int NOT NULL CHECK(qty>0),price numeric(24,2) NOT NULL CHECK(price>0),created timestamptz DEFAULT now());
CREATE INDEX by_order ON fills(orderid);
-- One immutable transfer represents both legs in the same asset.
CREATE TABLE ledger(fill text REFERENCES fills,asset int REFERENCES instruments,userid int REFERENCES users,version int,
 delta numeric NOT NULL CHECK(delta<>0),counterparty numeric GENERATED ALWAYS AS (-delta) STORED, PRIMARY KEY(fill,asset));
CREATE FUNCTION immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'append only'; END $$;
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON ledger FOR EACH ROW EXECUTE FUNCTION immutable();
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON fills FOR EACH ROW EXECUTE FUNCTION immutable();
CREATE TABLE balances(userid int,version int,asset int,qty numeric NOT NULL,average numeric NOT NULL,PRIMARY KEY(userid,version,asset));
CREATE FUNCTION book() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o orders; cash int; direction int;
BEGIN
 SELECT * INTO STRICT o FROM orders WHERE id=NEW.orderid FOR UPDATE;
 IF o.filled+NEW.qty>o.size OR o.status NOT IN ('FILLED','NEW','PENDING','PARTIALLY_FILLED','CANCEL_PENDING','IN_DOUBT') THEN RAISE EXCEPTION 'invalid fill'; END IF;
 SELECT id INTO STRICT cash FROM instruments WHERE ticker='ARS';
 direction:=CASE WHEN o.side IN ('BUY','CASH_OUT') THEN -1 ELSE 1 END;
 INSERT INTO ledger VALUES(NEW.id,cash,o.userid,o.version,direction*NEW.qty::numeric*NEW.price);
 IF o.instrumentid<>cash THEN
 INSERT INTO ledger VALUES(NEW.id,o.instrumentid,o.userid,o.version,-direction*NEW.qty);
 END IF;
 INSERT INTO balances AS b SELECT userid,version,asset,delta,NEW.price FROM ledger WHERE fill=NEW.id
 ON CONFLICT(userid,version,asset) DO UPDATE SET qty=b.qty+excluded.qty,
 average=CASE WHEN excluded.qty<=0 THEN b.average WHEN b.qty<=0 THEN excluded.average
 ELSE (b.average*b.qty+excluded.average*excluded.qty)/(b.qty+excluded.qty) END;
 UPDATE orders SET filled=filled+NEW.qty,status=CASE WHEN filled+NEW.qty=size THEN 'FILLED' ELSE 'PARTIALLY_FILLED' END,updated=now() WHERE id=o.id;
 RETURN NEW;
END $$;
CREATE TRIGGER book AFTER INSERT ON fills FOR EACH ROW EXECUTE FUNCTION book();
INSERT INTO orders(instrumentid,userid,size,price,side,status,type,datetime,version)
 SELECT instrumentid,userid,size,price,side,status,type,datetime,2 FROM orders WHERE side='CASH_IN';
INSERT INTO fills SELECT 'seed-'||id,id,size,price,datetime FROM orders WHERE status='FILLED' ORDER BY datetime,id;
CREATE VIEW assets AS
 WITH reserved AS (SELECT userid,version,CASE WHEN side='BUY' THEN (SELECT id FROM instruments WHERE ticker='ARS') ELSE instrumentid END asset,
 sum((size-filled)*CASE WHEN side='BUY' THEN price ELSE 1 END) amount FROM orders WHERE status IN ('NEW','PENDING','PARTIALLY_FILLED','CANCEL_PENDING','IN_DOUBT') GROUP BY 1,2,3)
 SELECT b.*,coalesce(r.amount,0) reserved,b.qty-coalesce(r.amount,0) available FROM balances b LEFT JOIN reserved r USING(userid,version,asset);
CREATE VIEW discrepancies AS
 SELECT userid,version,asset FROM balances FULL JOIN (SELECT userid,version,asset,sum(delta) actual FROM ledger GROUP BY 1,2,3) l USING(userid,version,asset) WHERE qty IS DISTINCT FROM actual;
