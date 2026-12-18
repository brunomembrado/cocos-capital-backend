-- Grants on this inert column permit SELECT FOR UPDATE without granting
-- the application write access to personal data or account identifiers.
ALTER TABLE users ADD COLUMN lock_marker boolean;
ALTER TABLE orders
  ADD CONSTRAINT valid_version CHECK (version IN (1,2)),
  ADD CONSTRAINT valid_fill_quantity CHECK (filled BETWEEN 0 AND size),
  ADD CONSTRAINT valid_order_side CHECK (side IN ('BUY','SELL','CASH_IN','CASH_OUT')),
  ADD CONSTRAINT valid_state CHECK (status IN (
    'NEW','PENDING','PARTIALLY_FILLED','FILLED','REJECTED',
    'IN_DOUBT','CANCEL_PENDING','CANCELLED'
  ));
ALTER TABLE reports ADD CONSTRAINT nonnegative_quantity CHECK (qty >= 0);
CREATE UNIQUE INDEX one_pending_report ON reports(orderid) WHERE applied IS NULL;
