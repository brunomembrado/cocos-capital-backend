CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

CREATE UNIQUE INDEX instrument_symbol ON instruments (ticker);
ALTER TABLE instruments ADD search text;

-- Maintain a normalized, indexable search key for accented company names.
CREATE FUNCTION searchable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.search := lower(unaccent(NEW.ticker || ' ' || NEW.name));
  RETURN NEW;
END $$;

CREATE TRIGGER normalize BEFORE INSERT OR UPDATE ON instruments
  FOR EACH ROW EXECUTE FUNCTION searchable();
UPDATE instruments SET name = name;
CREATE INDEX by_name ON instruments USING gin (search gin_trgm_ops);

ALTER TABLE marketdata
  ADD source text DEFAULT 'cocos',
  ADD observed timestamptz;

CREATE INDEX by_close ON marketdata (instrumentid, date DESC, id DESC)
  INCLUDE (close, previousclose);

-- Keep instruments with no market data visible to the search and risk services.
CREATE VIEW quotes AS
SELECT instruments.*, latest.close, latest.previousclose, latest.date,
       latest.source, latest.observed
FROM instruments
LEFT JOIN LATERAL (
  SELECT close, previousclose, date, source, observed
  FROM marketdata
  WHERE instrumentid = instruments.id
  ORDER BY date DESC, id DESC
  LIMIT 1
) AS latest ON true;
