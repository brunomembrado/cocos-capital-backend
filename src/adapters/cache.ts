import { eq } from "drizzle-orm";
import { prices, quotes } from "./postgres/schema";
import { marketUpdate } from "../domain/market";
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
  const feedRows = feed.parse(await response.json());
  const symbols = new Map(feedRows.map((row) => [row.symbol, row.c]));
  const now = new Date();
  const current = await db
    .select()
    .from(quotes)
    .where(eq(quotes.type, "ACCIONES"));
  const updates = current.flatMap((quote) =>
    marketUpdate(quote, symbols.get(quote.ticker), now),
  );
  if (!updates.length) return;
  await db.insert(prices).values(updates.map((update) => update.price));
  for (const { ticker } of updates) await cache.del("quote:" + ticker);
}
