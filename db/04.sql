CREATE FUNCTION emit_order(o orders) RETURNS void LANGUAGE sql AS $$
 INSERT INTO outbox(orderid,event) VALUES(o.id,to_jsonb(o))
$$;
CREATE FUNCTION trade(u int,v int,k text,b jsonb,cancel_id int) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE saved requests; o orders; q quotes; px numeric; n numeric; dir text=b->>'side'; kind text=b->>'type'; needed numeric; available_qty numeric; payload jsonb=jsonb_build_array(b,cancel_id);
BEGIN
 PERFORM 1 FROM users WHERE id=u FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'account' USING ERRCODE='P0404'; END IF;
 SELECT * INTO saved FROM requests WHERE userid=u AND version=v AND key=k;
 IF FOUND THEN
  IF saved.body<>payload THEN RAISE EXCEPTION 'key conflict' USING ERRCODE='P0409'; END IF;
  RETURN saved.result;
 END IF;
 IF cancel_id IS NOT NULL THEN
 SELECT * INTO o FROM orders WHERE id=cancel_id AND userid=u AND version=v FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'missing order' USING ERRCODE='P0404'; END IF;
 IF o.status<>'NEW' AND NOT(v=2 AND o.status IN ('PENDING','PARTIALLY_FILLED')) THEN RAISE EXCEPTION 'not cancellable' USING ERRCODE='P0409'; END IF;
 UPDATE orders SET status=CASE WHEN v=1 THEN 'CANCELLED' ELSE 'CANCEL_PENDING' END,updated=now() WHERE id=cancel_id RETURNING * INTO o;
 ELSE
 SELECT * INTO q FROM quotes WHERE ticker=b->>'ticker' AND type<>'MONEDA';
 IF NOT FOUND THEN RAISE EXCEPTION 'instrument' USING ERRCODE='P0404'; END IF;
 px:=CASE WHEN kind='MARKET' THEN q.close ELSE (b->>'price')::numeric END;
 n:=coalesce((b->>'size')::numeric,floor((b->>'amount')::numeric/nullif(px,0)),0);
 IF n>2147483647 THEN RAISE EXCEPTION 'size' USING ERRCODE='P0422'; END IF;
 needed:=CASE WHEN dir='BUY' THEN px*n ELSE n END;
 SELECT available INTO available_qty FROM assets WHERE userid=u AND version=v AND asset=CASE WHEN dir='BUY' THEN (SELECT id FROM instruments WHERE ticker='ARS') ELSE q.id END;
 o.reason:=CASE WHEN px IS NULL OR px<=0 THEN 'NO_PRICE' WHEN n<1 THEN 'ZERO_SIZE' WHEN coalesce(available_qty,0)<needed THEN 'INSUFFICIENT_ASSETS' END;
 INSERT INTO orders(instrumentid,userid,size,price,type,side,status,datetime,version,reason)
 VALUES(q.id,u,n,px,kind,dir,CASE WHEN o.reason IS NOT NULL THEN 'REJECTED' WHEN v=2 THEN 'PENDING' ELSE 'NEW' END,now(),v,o.reason) RETURNING * INTO o;
 IF v=1 AND kind='MARKET' AND o.status='NEW' THEN
 INSERT INTO fills(id,orderid,qty,price) VALUES('market-'||o.id,o.id,n,px);
 SELECT * INTO o FROM orders WHERE id=o.id;
 END IF;
 END IF;
 PERFORM emit_order(o);
 INSERT INTO requests VALUES(u,v,k,payload,to_jsonb(o));
 RETURN to_jsonb(o);
END $$;
