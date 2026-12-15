CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE UNIQUE INDEX instrument_symbol ON instruments(ticker);
ALTER TABLE instruments ADD search text;
CREATE FUNCTION searchable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 NEW.search:=lower(unaccent(NEW.ticker||' '||NEW.name));
 RETURN NEW;
END $$;
CREATE TRIGGER normalize BEFORE INSERT OR UPDATE ON instruments FOR EACH ROW EXECUTE FUNCTION searchable();
UPDATE instruments SET name=name;
CREATE INDEX by_name ON instruments USING gin(search gin_trgm_ops);
CREATE INDEX by_close ON marketdata(instrumentid,date DESC,id DESC) INCLUDE(close,previousclose);
ALTER TABLE marketdata ADD source text DEFAULT 'cocos', ADD observed timestamptz;
ALTER TABLE orders ALTER price TYPE numeric(24,2), ADD filled integer NOT NULL DEFAULT 0,
 ADD version int NOT NULL DEFAULT 1, ADD reason text, ADD updated timestamptz DEFAULT now();
CREATE INDEX history ON orders(userid,version,id DESC);
CREATE INDEX holds ON orders(userid,version,instrumentid) WHERE status IN ('NEW','PENDING','PARTIALLY_FILLED','IN_DOUBT','CANCEL_PENDING');
CREATE TABLE identities(subject text PRIMARY KEY, userid int UNIQUE NOT NULL REFERENCES users);
CREATE TABLE requests(userid int,version int,key text,body jsonb,result jsonb,PRIMARY KEY(userid,version,key));
CREATE TABLE outbox(id bigserial PRIMARY KEY,orderid int REFERENCES orders, event jsonb, sent timestamptz);
CREATE INDEX unsent ON outbox(id) WHERE sent IS NULL;
CREATE VIEW quotes AS SELECT i.*,q.close,q.previousclose,q.date,q.source,q.observed
 FROM instruments i LEFT JOIN LATERAL (SELECT * FROM marketdata WHERE instrumentid=i.id ORDER BY date DESC,id DESC LIMIT 1) q ON true;
