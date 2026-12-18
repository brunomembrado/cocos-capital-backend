ALTER TABLE orders
  ALTER price TYPE numeric(24, 2),
  ADD filled integer NOT NULL DEFAULT 0,
  ADD version integer NOT NULL DEFAULT 1,
  ADD reason text,
  ADD updated timestamptz DEFAULT now();

CREATE INDEX history ON orders (userid, version, id DESC);
CREATE INDEX holds ON orders (userid, version, instrumentid)
  WHERE status IN ('NEW','PENDING','PARTIALLY_FILLED','IN_DOUBT','CANCEL_PENDING');
CREATE INDEX simulator_ready ON orders (updated, id)
  WHERE version = 2 AND status IN ('PENDING','NEW','PARTIALLY_FILLED','CANCEL_PENDING');

CREATE TABLE identities (
  subject text PRIMARY KEY,
  userid integer UNIQUE NOT NULL REFERENCES users
);

CREATE TABLE requests (
  userid integer,
  version integer,
  key text,
  body jsonb,
  result jsonb,
  PRIMARY KEY (userid, version, key)
);

CREATE TABLE fills (
  id text PRIMARY KEY,
  orderid integer NOT NULL REFERENCES orders,
  qty integer NOT NULL CHECK (qty > 0),
  price numeric(24, 2) NOT NULL CHECK (price > 0),
  created timestamptz DEFAULT now()
);
CREATE INDEX by_order ON fills (orderid);

-- Every transfer has an equal and opposite leg in the same asset.
CREATE TABLE ledger (
  fill text REFERENCES fills,
  asset integer REFERENCES instruments,
  userid integer REFERENCES users,
  version integer,
  delta numeric NOT NULL CHECK (delta <> 0),
  counterparty numeric GENERATED ALWAYS AS (-delta) STORED,
  PRIMARY KEY (fill, asset)
);

CREATE FUNCTION immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'append only';
END $$;

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON ledger
  FOR EACH ROW EXECUTE FUNCTION immutable();
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON fills
  FOR EACH ROW EXECUTE FUNCTION immutable();

CREATE TABLE balances (
  userid integer,
  version integer,
  asset integer,
  qty numeric NOT NULL,
  average numeric NOT NULL,
  PRIMARY KEY (userid, version, asset)
);

-- Independent audit projection. A missing balance also counts as a discrepancy.
CREATE VIEW discrepancies AS
SELECT userid, version, asset
FROM balances
FULL JOIN (
  SELECT userid, version, asset, sum(delta) AS actual
  FROM ledger
  GROUP BY userid, version, asset
) AS totals USING (userid, version, asset)
WHERE qty IS DISTINCT FROM actual;

CREATE TABLE reports (
  id text PRIMARY KEY,
  orderid integer REFERENCES orders,
  qty integer,
  price numeric,
  created timestamptz DEFAULT now(),
  applied timestamptz
);
CREATE INDEX unapplied ON reports (created) WHERE applied IS NULL;

CREATE TABLE worker_health (
  name text PRIMARY KEY,
  seen_at timestamptz NOT NULL
);

CREATE TABLE order_context (
  orderid integer PRIMARY KEY REFERENCES orders,
  request_id text NOT NULL,
  trace_id text NOT NULL
);

CREATE TABLE outbox (
  id bigserial PRIMARY KEY,
  orderid integer REFERENCES orders,
  event jsonb,
  sent timestamptz,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0
);
CREATE INDEX unsent ON outbox (id) WHERE sent IS NULL;
CREATE INDEX unsent_by_user ON outbox ((event->>'userid'), id) WHERE sent IS NULL;
