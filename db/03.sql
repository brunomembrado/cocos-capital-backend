CREATE FUNCTION portfolio(u int,v int) RETURNS jsonb STABLE LANGUAGE sql AS $$
WITH p AS (SELECT a.*,q.ticker,q.close,q.previousclose FROM assets a JOIN quotes q ON q.id=a.asset WHERE a.userid=u AND a.version=v AND qty<>0)
SELECT jsonb_build_object(
 'cash',coalesce(max(qty) FILTER(WHERE ticker='ARS'),0)::text,
 'available',coalesce(max(available) FILTER(WHERE ticker='ARS'),0)::text,
 'reserved',coalesce(max(reserved) FILTER(WHERE ticker='ARS'),0)::text,
 'total',CASE WHEN count(*) FILTER(WHERE ticker<>'ARS' AND close IS NULL)=0 THEN coalesce(sum(qty*CASE WHEN ticker='ARS' THEN 1 ELSE close END),0)::text END,
 'positions',coalesce(jsonb_agg(jsonb_build_object('ticker',ticker,'quantity',qty,'available',greatest(0,available),'reserved',reserved,
 'anomaly',qty<0,'value',(qty*close)::text,'returnPct',case when qty>0 then round(100*(close/average-1),4) end,
 'dailyPct',round(100*(close/nullif(previousclose,0)-1),4)) ORDER BY ticker) FILTER(WHERE ticker<>'ARS'),'[]')) FROM p
$$;
CREATE FUNCTION search_assets(term text) RETURNS TABLE(id int,ticker varchar,name varchar) STABLE LANGUAGE sql AS $$
 WITH t AS (SELECT lower(unaccent(term)) s)
 SELECT i.id,i.ticker,i.name FROM instruments i,t WHERE type<>'MONEDA' AND
 (i.search LIKE '%'||s||'%' OR i.search %> s)
 ORDER BY i.ticker=upper(s) DESC,starts_with(i.ticker,upper(s)) DESC,word_similarity(s,i.search) DESC,i.ticker LIMIT 50
$$;
