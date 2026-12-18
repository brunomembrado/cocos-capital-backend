import {
  and,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  notExists,
  or,
  sql,
  count,
  ne,
} from "drizzle-orm";
import { simulate } from "../../domain/execution";
import { lockAccount, type Session } from "./account";
import { eventFor, publish, settle } from "./settlement";
import {
  health,
  orders,
  reports,
  quotes,
  fills,
  sockets,
  tickets,
  discrepancies,
} from "./schema";

async function simulateNext(db: Session) {
  const [order] = await db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.version, 2),
        inArray(orders.status, [
          "NEW",
          "PENDING",
          "CANCEL_PENDING",
          "PARTIALLY_FILLED",
        ]),
        lt(orders.updated, sql`now()-interval '1 second'`),
        notExists(
          db
            .select()
            .from(reports)
            .where(
              and(eq(reports.orderid, orders.id), isNull(reports.applied)),
            ),
        ),
      ),
    )
    .orderBy(orders.updated, orders.id)
    .limit(1)
    .for("update", { skipLocked: true });
  if (!order) return;
  const [quote] = await db
    .select({ close: quotes.close })
    .from(quotes)
    .where(eq(quotes.id, order.instrumentid));
  const report = simulate(order, quote.close);
  if (!report) {
    const status = order.status === "PENDING" ? "NEW" : order.status;
    await db
      .update(orders)
      .set({ status, updated: new Date() })
      .where(eq(orders.id, order.id));
    return;
  }
  await db.insert(reports).values(report);
  return { ...(await eventFor(db, order)), status: "REPORTED" };
}

async function reconcileNext(db: Session, target: number | null) {
  const [report] = await db
    .select()
    .from(reports)
    .where(
      and(
        isNull(reports.applied),
        target === null ? undefined : eq(reports.orderid, target),
      ),
    )
    .orderBy(reports.created)
    .limit(1)
    .for("update", { skipLocked: true });
  if (!report) return;
  const match = and(eq(orders.id, report.orderid), eq(orders.version, 2));
  const [owner] = await db
    .select({ id: orders.userid })
    .from(orders)
    .where(match);
  if (!owner) throw Error("Unknown simulator order");
  // Same lock order as cancellation: account first, then order.
  await lockAccount(db, owner.id);
  const [order] = await db.select().from(orders).where(match).for("update");
  const result = await settle(db, order, report);
  await db
    .update(reports)
    .set({ applied: new Date() })
    .where(eq(reports.id, report.id));
  return publish(db, result);
}

export function executionStep(
  db: Session,
  job: "simulate" | "reconcile",
  target: number | null,
) {
  return db.transaction(async (tx) => {
    const result =
      job === "simulate"
        ? await simulateNext(tx)
        : await reconcileNext(tx, target);
    if (target === null) {
      const now = sql`now()`;
      await tx
        .insert(health)
        .values({ name: job, seenAt: now })
        .onConflictDoUpdate({
          target: health.name,
          set: { seenAt: now },
          setWhere: lt(health.seenAt, sql`now()-interval '5 seconds'`),
        });
    }
    return result;
  });
}
export function audit(db: Session) {
  return db.transaction(async (tx) => {
    await tx
      .update(orders)
      .set({ status: "IN_DOUBT" })
      .where(
        and(
          eq(orders.version, 2),
          eq(orders.status, "PENDING"),
          lt(orders.updated, sql`now()-interval '30 seconds'`),
        ),
      );
    await tx.delete(tickets).where(lt(tickets.expires, sql`now()`));
    await tx.delete(sockets).where(lt(sockets.expires, sql`now()`));
    const [ledger] = await tx.select({ total: count() }).from(discrepancies);
    const [missing] = await tx
      .select({ total: count() })
      .from(reports)
      .leftJoin(fills, eq(reports.id, fills.id))
      .where(
        and(
          sql`${reports.applied} is not null`,
          gt(reports.qty, 0),
          or(
            isNull(fills.id),
            ne(fills.qty, reports.qty),
            ne(fills.price, reports.price),
            ne(fills.orderid, reports.orderid),
          ),
        ),
      );
    return ledger.total + missing.total;
  });
}
