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
import { randomUUID } from "node:crypto";
import { applyReport, simulate, type Report } from "../../domain/execution";
import {
  venueRequest,
  type Venue,
  type VenueRequest,
} from "../../application/venue";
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
  venueCommands,
} from "./schema";

async function claimVenueCommand(db: Session) {
  const [retry] = await db
    .select()
    .from(venueCommands)
    .where(lt(venueCommands.retryAt, sql`now()`))
    .orderBy(venueCommands.retryAt, venueCommands.orderid)
    .limit(1)
    .for("update", { skipLocked: true });
  const nextRetry = sql`now() + interval '3 seconds'`;
  if (retry) {
    await db
      .update(venueCommands)
      .set({ retryAt: nextRetry })
      .where(eq(venueCommands.orderid, retry.orderid));
    return retry.request;
  }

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
            .from(venueCommands)
            .where(eq(venueCommands.orderid, orders.id)),
        ),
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
  const request = venueRequest.parse({
    key: randomUUID(),
    order,
    close: quote.close,
  });
  await db.insert(venueCommands).values({
    orderid: order.id,
    request,
    retryAt: nextRetry,
  });
  return request;
}

async function recordVenueResult(
  db: Session,
  request: VenueRequest,
  report: Report | null,
) {
  const orderId = request.order.id;
  const [order] = await db
    .select()
    .from(orders)
    .where(eq(orders.id, orderId))
    .for("update");
  const [pending] = await db
    .select()
    .from(venueCommands)
    .where(eq(venueCommands.orderid, orderId));
  if (pending?.request.key !== request.key) return;

  if (report) {
    applyReport(order, report);
    await db.insert(reports).values(report);
  } else {
    const status = order.status === "PENDING" ? "NEW" : order.status;
    await db
      .update(orders)
      .set({ status, updated: new Date() })
      .where(eq(orders.id, order.id));
  }
  await db.delete(venueCommands).where(eq(venueCommands.orderid, orderId));
  if (report) return { ...(await eventFor(db, order)), status: "REPORTED" };
}

const inProcessVenue: Venue = {
  async execute({ order, close, key }) {
    const report = simulate(order, close);
    return report && { ...report, id: key };
  },
};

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

export async function executionStep(
  db: Session,
  job: "simulate" | "reconcile",
  target: number | null,
  venue: Venue = inProcessVenue,
) {
  const request =
    job === "simulate" ? await db.transaction(claimVenueCommand) : undefined;
  const report = request ? await venue.execute(request) : null;
  return db.transaction(async (tx) => {
    const result =
      job === "simulate"
        ? request && (await recordVenueResult(tx, request, report))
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
          notExists(
            tx
              .select()
              .from(venueCommands)
              .where(eq(venueCommands.orderid, orders.id)),
          ),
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
