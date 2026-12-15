CREATE TABLE tickets(token uuid PRIMARY KEY DEFAULT gen_random_uuid(), userid int, version int, expires timestamptz DEFAULT now()+interval '30 seconds');
CREATE TABLE sockets(connection text PRIMARY KEY, userid int,version int,channel text,expires timestamptz DEFAULT now()+interval '10 minutes');
CREATE INDEX subscriptions ON sockets(channel,version,userid);
CREATE FUNCTION notify_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='marketdata' THEN
 PERFORM pg_notify('changes','quote:'||(SELECT ticker FROM instruments WHERE id=NEW.instrumentid));
 ELSE
 PERFORM pg_notify('changes',NEW.userid||':'||NEW.version);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER market_event AFTER INSERT ON marketdata FOR EACH ROW EXECUTE FUNCTION notify_change();
CREATE TRIGGER order_event AFTER INSERT OR UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION notify_change();
