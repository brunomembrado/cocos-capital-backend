import {
  and,
  eq,
  gt,
  isNull,
  lt,
  notExists,
  or,
  sql,
  count,
  ne,
} from "drizzle-orm";
import { dispatchNext } from "../../application/execution-saga";
import type { Venue } from "../../application/venue";
import { simulate } from "../../domain/execution";
import { claimVenueCommand, recordVenueResult } from "./venue-commands";
import { lockAccount, type Session } from "./account";
import { publish, settle } from "./settlement";
import {
  health,
  orders,
  reports,
  fills,
  sockets,
  tickets,
  discrepancies,
  venueCommands,
} from "./schema";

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
  // A failed outbox insert must roll back both the fill and the applied marker.
  const result = await settle(db, order, report);
  await db
    .update(reports)
    .set({ applied: new Date() })
    .where(eq(reports.id, report.id));
  return publish(db, result);
}

type Job = "simulate" | "reconcile";

async function heartbeat(tx: Session, job: Job) {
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

export async function executionStep(
  db: Session,
  job: Job,
  target: number | null,
  venue: Venue = inProcessVenue,
) {
  if (job === "reconcile") {
    return db.transaction(async (tx) => {
      const event = await reconcileNext(tx, target);
      // A targeted SQS delivery says nothing about the periodic recovery scan.
      if (target === null) await heartbeat(tx, job);
      return event;
    });
  }

  return dispatchNext(
    {
      claim: () =>
        db.transaction(async (tx) => {
          const request = await claimVenueCommand(tx);
          if (!request) await heartbeat(tx, job);
          return request;
        }),
      record: (request, report) =>
        db.transaction(async (tx) => {
          const event = await recordVenueResult(tx, request, report);
          await heartbeat(tx, job);
          return event;
        }),
    },
    venue,
  );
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
