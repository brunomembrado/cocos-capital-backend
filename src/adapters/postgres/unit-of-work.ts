import { and, eq, gt, ne, sql, inArray } from "drizzle-orm";
import type { Command, Receipt } from "../../application/ports";
import type {
  TradingSession,
  UnitOfWork,
  NewOrder,
} from "../../application/place-order";

import { availableForTrade, lockAccount, type Session } from "./account";
import { context, health, orders, quotes, requests } from "./schema";
import { publish, settle } from "./settlement";

export class PostgresUnitOfWork implements UnitOfWork {
  constructor(private db: Session) {}
  withLockedAccount(
    command: Command,
    work: (session: TradingSession) => Promise<Receipt>,
  ) {
    return this.db.transaction(async (tx) => {
      // Serialize the balance check and reservation, including concurrent retries.
      await lockAccount(tx, command.user);
      return work(new OrderRepository(tx, command));
    });
  }
}

class OrderRepository implements TradingSession {
  constructor(
    private db: Session,
    private command: Command,
  ) {}
  async previous() {
    const { user, version, key } = this.command;
    // Historical receipts stored numeric JSON. Convert before the JS driver parses it.
    const [saved] = await this.db
      .select({
        body: requests.body,
        result: sql<Receipt>`${requests.result} || jsonb_build_object('price',${requests.result}->>'price')`,
      })
      .from(requests)
      .where(
        and(
          eq(requests.userid, user),
          eq(requests.version, version),
          eq(requests.key, key),
        ),
      );
    return saved;
  }
  async ready() {
    const workers = await this.db
      .select()
      .from(health)
      .where(
        and(
          inArray(health.name, ["simulate", "reconcile"]),
          gt(health.seenAt, sql`now()-interval '30 seconds'`),
        ),
      );
    return workers.length === 2;
  }
  async instrument(ticker: string) {
    const [instrument] = await this.db
      .select({ id: quotes.id, close: quotes.close })
      .from(quotes)
      .where(and(eq(quotes.ticker, ticker), ne(quotes.type, "MONEDA")));
    return instrument;
  }
  async available(asset: number | "ARS") {
    const { user, version } = this.command;
    return availableForTrade(this.db, user, version, asset);
  }
  async insert(order: NewOrder) {
    const [result] = await this.db
      .insert(orders)
      .values({ ...order, datetime: new Date() })
      .returning();
    return result;
  }
  async findForUpdate(id: number) {
    const { user, version } = this.command;
    const [order] = await this.db
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.id, id),
          eq(orders.userid, user),
          eq(orders.version, version),
        ),
      )
      .for("update");
    return order;
  }
  async cancel(id: number, status: string) {
    const [order] = await this.db
      .update(orders)
      .set({ status, updated: new Date() })
      .where(eq(orders.id, id))
      .returning();
    return order;
  }
  fill(order: typeof orders.$inferSelect) {
    return settle(this.db, order, {
      id: "market-" + order.id,
      orderid: order.id,
      price: order.price,
      qty: order.size,
    });
  }
  async record(
    order: typeof orders.$inferSelect,
    body: unknown,
    result: Receipt,
  ) {
    const { user, version, key, context: trace } = this.command;
    await this.db
      .insert(context)
      .values({ orderid: order.id, ...trace })
      .onConflictDoUpdate({ target: context.orderid, set: trace });
    // The order, outbox event and receipt must survive or roll back together.
    await publish(this.db, order);
    await this.db
      .insert(requests)
      .values({ userid: user, version, key, body, result });
  }
}
