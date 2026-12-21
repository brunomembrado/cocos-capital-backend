import { and, eq } from "drizzle-orm";
import type { OrderRow } from "../../application/ports";

import { applyReport, type Report } from "../../domain/execution";
import { post, transfers } from "../../domain/ledger";
import { cashAsset, type Session } from "./account";
import { balances, context, fills, ledger, orders, outbox } from "./schema";

// Called only after locking the account. The seed importer holds the migration lock.
export async function bookFill(
  db: Session,
  order: OrderRow,
  report: Report,
  created: Date,
) {
  const cash = await cashAsset(db);
  const price = report.price!;
  const { userid, version } = order;
  await db.insert(fills).values({ ...report, price, created });
  for (const { asset, delta } of transfers(
    order.side,
    order.instrumentid,
    cash,
    report.qty,
    price,
  )) {
    const account = { userid, version, asset };
    await db
      .insert(ledger)
      .values({ ...account, fill: report.id, delta: delta.toString() });
    const [previous] = await db
      .select()
      .from(balances)
      .where(
        and(
          eq(balances.userid, userid),
          eq(balances.version, version),
          eq(balances.asset, asset),
        ),
      );
    const balance = post(previous, delta, price);
    await db
      .insert(balances)
      .values({ ...account, ...balance })
      .onConflictDoUpdate({
        target: [balances.userid, balances.version, balances.asset],
        set: balance,
      });
  }
}

export async function settle(db: Session, order: OrderRow, report: Report) {
  const next = applyReport(order, report);
  const updated = new Date();
  // Cancellation releases the open hold without reversing earlier fills.
  if (report.qty > 0) await bookFill(db, order, report, updated);
  const [result] = await db
    .update(orders)
    .set({ ...next, updated })
    .where(eq(orders.id, order.id))
    .returning();
  return result;
}

export async function eventFor(db: Session, order: OrderRow) {
  const [trace] = await db
    .select({ requestId: context.requestId, traceId: context.traceId })
    .from(context)
    .where(eq(context.orderid, order.id));
  const { id, status, version, userid } = order;
  return { ...trace, id, userid, orderId: id, status, version };
}

export async function publish(db: Session, order: OrderRow) {
  const event = await eventFor(db, order);
  await db.insert(outbox).values({ orderid: order.id, event });
  return event;
}
