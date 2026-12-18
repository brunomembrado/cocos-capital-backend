CREATE TABLE tickets (
  token uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  userid integer,
  version integer,
  expires timestamptz DEFAULT now() + interval '30 seconds'
);

CREATE TABLE sockets (
  connection text PRIMARY KEY,
  userid integer,
  version integer,
  channel text,
  expires timestamptz DEFAULT now() + interval '10 minutes',
  revision bigint DEFAULT 1,
  delivered bigint DEFAULT 0
);
CREATE INDEX subscriptions ON sockets (channel, version, userid);
CREATE INDEX pending_sockets ON sockets (expires) WHERE revision > delivered;

-- PostgreSQL delivers NOTIFY only after commit. Compose uses this local transport.
CREATE FUNCTION notify_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'marketdata' THEN
    PERFORM pg_notify('changes', 'quote:' || (
      SELECT ticker FROM instruments WHERE id = NEW.instrumentid
    ));
  ELSE
    PERFORM pg_notify('changes', NEW.userid || ':' || NEW.version);
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER market_event AFTER INSERT ON marketdata
  FOR EACH ROW EXECUTE FUNCTION notify_change();
CREATE TRIGGER order_event AFTER INSERT OR UPDATE ON orders
  FOR EACH ROW EXECUTE FUNCTION notify_change();

-- AWS connections use durable revision counters instead of a local listener.
CREATE FUNCTION wake_subscribers() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'marketdata' THEN
    UPDATE sockets SET revision = revision + 1
    WHERE channel = 'quote:' || (
      SELECT ticker FROM instruments WHERE id = NEW.instrumentid
    );
  ELSE
    UPDATE sockets SET revision = revision + 1
    WHERE userid = NEW.userid AND version = NEW.version
      AND channel IN ('portfolio', 'orders');
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER push_market AFTER INSERT ON marketdata
  FOR EACH ROW EXECUTE FUNCTION wake_subscribers();
CREATE TRIGGER push_order AFTER INSERT OR UPDATE ON orders
  FOR EACH ROW EXECUTE FUNCTION wake_subscribers();
