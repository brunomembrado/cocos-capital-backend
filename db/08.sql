-- Trace identifiers are separate from business data and idempotency keys.
CREATE TABLE order_context(
  orderid int PRIMARY KEY REFERENCES orders,
  request_id text NOT NULL,
  trace_id text NOT NULL
);
CREATE TABLE worker_health(name text PRIMARY KEY, seen_at timestamptz NOT NULL);
ALTER TABLE outbox ADD lease_until timestamptz, ADD attempts int NOT NULL DEFAULT 0;
CREATE INDEX pending_reports ON reports(orderid) WHERE applied IS NULL;
CREATE INDEX simulator_ready ON orders(updated,id)
 WHERE version=2 AND status IN ('PENDING','NEW','PARTIALLY_FILLED','CANCEL_PENDING');

CREATE FUNCTION submit_command(u int,v int,k text,b jsonb,cancel_id int,req text,trace text)
 RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE result jsonb;
BEGIN
 -- This is also a privilege boundary. Direct callers cannot issue cash
 -- transfers or bypass the size, price and version checks in the API.
 IF v IS NULL OR v NOT IN (1,2) OR k IS NULL OR k !~ '^[A-Za-z0-9_.:-]{1,128}$'
    OR (cancel_id IS NOT NULL AND b IS NOT NULL) THEN
   RAISE EXCEPTION 'invalid command' USING ERRCODE='P0422';
 END IF;
 IF cancel_id IS NULL AND NOT coalesce(
   jsonb_typeof(b)='object' AND b->>'side' IN ('BUY','SELL') AND
   b->>'ticker' ~ '^[A-Z0-9.-]{1,10}$' AND
   ((b->>'type'='MARKET' AND NOT b?'price') OR
    (b->>'type'='LIMIT' AND b->>'price' ~ '^[0-9]{1,14}([.][0-9]{1,2})?$' AND (b->>'price')::numeric>0)) AND
   ((b?'size' AND NOT b?'amount' AND b->>'size' ~ '^[1-9][0-9]{0,9}$') OR
    (b?'amount' AND NOT b?'size' AND b->>'amount' ~ '^[0-9]{1,14}([.][0-9]{1,2})?$' AND (b->>'amount')::numeric>0)),
   false) THEN
   RAISE EXCEPTION 'invalid trade' USING ERRCODE='P0422';
 END IF;
 -- A disabled simulator must not silently lock up a new reservation.
 -- Historical retries and cancellation requests remain available.
 IF v=2 AND cancel_id IS NULL AND
    NOT EXISTS (SELECT FROM requests WHERE userid=u AND version=v AND key=k) AND
    (SELECT count(*) FROM worker_health WHERE name IN ('simulate','reconcile')
       AND seen_at>clock_timestamp()-interval '30 seconds')<2 THEN
   RAISE EXCEPTION 'execution unavailable' USING ERRCODE='P0503';
 END IF;
 PERFORM set_config('cocos.request_id',req,true);
 PERFORM set_config('cocos.trace_id',trace,true);
 result:=trade(u,v,k,b,cancel_id);
 RETURN result||jsonb_build_object('price',result->>'price');
END $$;

CREATE OR REPLACE FUNCTION emit_order(o orders) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
 req text:=nullif(current_setting('cocos.request_id',true),'');
 trace text:=nullif(current_setting('cocos.trace_id',true),'');
 details jsonb;
BEGIN
 IF req IS NOT NULL AND trace IS NOT NULL THEN
   INSERT INTO order_context VALUES (o.id,req,trace)
   ON CONFLICT(orderid) DO UPDATE SET request_id=excluded.request_id,trace_id=excluded.trace_id;
 ELSE
   SELECT request_id,trace_id INTO req,trace FROM order_context WHERE orderid=o.id;
 END IF;
 details:=jsonb_build_object('requestId',req,'traceId',trace,'orderId',o.id,'version',o.version,'status',o.status);
 PERFORM set_config('cocos.job',details::text,true);
 INSERT INTO outbox(orderid,event) VALUES(o.id,details||jsonb_build_object('userid',o.userid,'id',o.id));
END $$;

-- Let the worker log only a committed report, including orders that were
-- submitted on another host. Transaction-local settings cannot leak via pg.Pool.
CREATE FUNCTION report_job() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE details jsonb;
BEGIN
 SELECT jsonb_build_object('requestId',request_id,'traceId',trace_id,
   'orderId',NEW.orderid,'version',2,'status','REPORTED')
 INTO details FROM order_context WHERE orderid=NEW.orderid;
 PERFORM set_config('cocos.job',details::text,true);
 RETURN NEW;
END $$;
CREATE TRIGGER reported AFTER INSERT ON reports FOR EACH ROW EXECUTE FUNCTION report_job();

CREATE FUNCTION execution_step(job text,target int DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
 IF (session_user='cocos_simulator' AND job<>'simulate')
    OR (session_user='cocos_execution' AND job<>'reconcile') THEN
   RAISE insufficient_privilege;
 END IF;
 PERFORM set_config('cocos.job','',true);
 IF job='simulate' THEN PERFORM simulate();
 ELSIF job='reconcile' THEN PERFORM reconcile(target);
 ELSE RAISE EXCEPTION 'unknown job';
 END IF;
 IF target IS NULL AND NOT EXISTS(
   SELECT FROM worker_health WHERE name=job AND seen_at>now()-interval '5 seconds'
 ) THEN
   INSERT INTO worker_health VALUES(job,now()) ON CONFLICT(name) DO UPDATE SET seen_at=excluded.seen_at;
 END IF;
 RETURN nullif(current_setting('cocos.job',true),'')::jsonb;
END $$;

-- The FIFO group is the user. A leased earlier event blocks only that group.
CREATE INDEX unsent_by_user ON outbox((event->>'userid'),id) WHERE sent IS NULL;
