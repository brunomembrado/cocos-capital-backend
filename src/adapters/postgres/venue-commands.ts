import { and, eq, inArray, isNull, lt, notExists, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { applyReport, type Report } from "../../domain/execution";
import { venueRequest, type VenueRequest } from "../../application/venue";
import type { Session } from "./account";
import { eventFor } from "./settlement";
import { orders, quotes, reports, venueCommands } from "./schema";

export async function claimVenueCommand(db: Session) {
  const [retry] = await db
    .select()
    .from(venueCommands)
    .where(lt(venueCommands.retryAt, sql`now()`))
    .orderBy(venueCommands.retryAt, venueCommands.orderid)
    .limit(1)
    .for("update", { skipLocked: true });
  const nextRetry = sql`now() + interval '3 seconds'`;
  // Retry the original price and order snapshot even if the client has since cancelled.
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

export async function recordVenueResult(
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
  // A slower retry may arrive after another worker has replaced this command.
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
