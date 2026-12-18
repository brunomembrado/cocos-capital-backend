CREATE TABLE venue_commands (
  orderid integer PRIMARY KEY REFERENCES orders,
  request jsonb NOT NULL,
  retry_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX venue_retry ON venue_commands (retry_at, orderid);
