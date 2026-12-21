import { eq, and, isNull, lt, or, sql, notExists } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { executionStep } from "./postgres/jobs";
import { outbox } from "./postgres/schema";
import type { Database } from "./postgres";
import { logEvent } from "../application/request-context";
import {
  SQSClient,
  SendMessageCommand,
  ReceiveMessageCommand,
  DeleteMessageCommand,
} from "@aws-sdk/client-sqs";
import type { Venue } from "../application/venue";
import { z } from "zod";

export async function runStep(
  db: Database,
  job: "simulate" | "reconcile",
  target: number | null = null,
  venue?: Venue,
) {
  const event = await executionStep(db, job, target, venue);
  if (event) logEvent("order." + job, event);
}

const envelope = z.object({
  id: z.number().int().positive(),
  requestId: z
    .string()
    .regex(/^[\w-]{1,64}$/)
    .nullish(),
  traceId: z
    .string()
    .regex(/^[a-f0-9]{32}$/)
    .nullish(),
});

export async function relay(db: Database, sqs: SQSClient, url: string) {
  // Claim before the network call. After a crash the lease expires and the
  // original deduplication ID is reused. Keep each account's events in order.
  const older = alias(outbox, "older");
  const next = db
    .select({ id: outbox.id })
    .from(outbox)
    .where(
      and(
        isNull(outbox.sent),
        or(isNull(outbox.lease), lt(outbox.lease, sql`now()`)),
        notExists(
          db
            .select()
            .from(older)
            .where(
              and(
                isNull(older.sent),
                lt(older.id, outbox.id),
                sql`${older.event}->>'userid'=${outbox.event}->>'userid'`,
              ),
            ),
        ),
      ),
    )
    .orderBy(outbox.id)
    .limit(1)
    .for("update", { skipLocked: true });
  const [event] = await db
    .update(outbox)
    .set({
      lease: sql`now()+interval '60 seconds'`,
      attempts: sql`${outbox.attempts}+1`,
    })
    .where(eq(outbox.id, next))
    .returning();
  if (event) {
    await sqs.send(
      new SendMessageCommand({
        QueueUrl: url,
        MessageGroupId: String(event.event.userid),
        MessageDeduplicationId: String(event.id),
        MessageBody: JSON.stringify(event.event),
      }),
    );
    await db
      .update(outbox)
      .set({ sent: new Date() })
      .where(and(eq(outbox.id, event.id), eq(outbox.attempts, event.attempts)));
    logEvent("order.published", {
      requestId: event.event.requestId,
      traceId: event.event.traceId,
      orderId: event.event.id,
      eventId: String(event.id),
      attempt: event.attempts,
    });
  }
  const { Messages } = await sqs.send(
    new ReceiveMessageCommand({
      QueueUrl: url,
      MaxNumberOfMessages: 10,
      WaitTimeSeconds: event ? 0 : 1,
    }),
  );
  for (const msg of Messages ?? []) {
    const { id, requestId, traceId } = envelope.parse(JSON.parse(msg.Body!));
    // SQS can redeliver. Only unapplied PostgreSQL reports can move money.
    await runStep(db, "reconcile", id);
    await sqs.send(
      new DeleteMessageCommand({
        QueueUrl: url,
        ReceiptHandle: msg.ReceiptHandle,
      }),
    );
    logEvent("order.consumed", {
      requestId,
      traceId,
      orderId: id,
      eventId: msg.MessageId,
    });
  }
}
export function interval(task: () => Promise<unknown>, ms: number) {
  const run = async () => {
    try {
      await task();
    } catch {
      logEvent("worker.failed", { level: "error" });
    } finally {
      setTimeout(run, ms);
    }
  };
  void run();
}
