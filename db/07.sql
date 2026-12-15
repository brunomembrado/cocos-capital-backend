ALTER TABLE sockets ADD revision bigint DEFAULT 1, ADD delivered bigint DEFAULT 0;
CREATE INDEX pending_sockets ON sockets(expires) WHERE revision>delivered;
CREATE FUNCTION wake_subscribers() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='marketdata' THEN
 UPDATE sockets SET revision=revision+1 WHERE channel='quote:'||(SELECT ticker FROM instruments WHERE id=NEW.instrumentid);
 ELSE
 UPDATE sockets SET revision=revision+1 WHERE userid=NEW.userid AND version=NEW.version AND channel IN ('portfolio','orders');
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER push_market AFTER INSERT ON marketdata FOR EACH ROW EXECUTE FUNCTION wake_subscribers();
CREATE TRIGGER push_order AFTER INSERT OR UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION wake_subscribers();
