import type { Redis } from "ioredis";
import type { Database } from "./postgres";
import type { ReadCache } from "../application/ports";
import { z } from "zod";
export class Cache implements ReadCache {
  private pending = new Map<string, Promise<unknown>>();
  constructor(private redis: Pick<Redis, "get" | "set">) {}
  async read<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
    const hit = await this.redis.get(key).catch(() => null);
    if (hit) return JSON.parse(hit) as T;
    if (!this.pending.has(key)) {
      const result = load()
        .then(async (value) => {
          if (value !== undefined)
            await this.redis
              .set(
                key,
                JSON.stringify(value),
                "EX",
                ttl + Math.floor(Math.random() * ttl * 0.1),
              )
              .catch(() => null);
          return value;
        })
        .finally(() => this.pending.delete(key));
      this.pending.set(key, result);
    }
    return this.pending.get(key) as Promise<T>;
  }
}
const feed = z.array(
  z.object({ symbol: z.string(), c: z.number().nullable() }),
);
export async function ingest(
  db: Database,
  cache: Pick<Redis, "del">,
  request = fetch,
) {
  const response = await request("https://data912.com/live/arg_stocks", {
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw Error("Data912 unavailable");
  const prices = feed.parse(await response.json());
  const changes = await db.query<{ ticker: string }>(
    `insert into marketdata(instrumentid,date,close,previousclose,source,observed)
 select q.id,current_date,d.c,case when q.source<>'data912' then null
 when q.date=current_date then q.previousclose
 when q.date>=current_date-4 then q.close end,'data912',now()
 from jsonb_to_recordset($1::jsonb) as d(symbol text,c numeric) join quotes q on q.ticker=d.symbol
 where d.c>0 and q.type='ACCIONES' and (q.date is distinct from current_date or q.close is distinct from round(d.c,2))
 returning (select ticker from instruments where id=instrumentid) ticker`,
    [JSON.stringify(prices)],
  );
  for (const { ticker } of changes.rows) await cache.del("quote:" + ticker);
}
