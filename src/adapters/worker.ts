import type { Database } from "./postgres";
import { logEvent } from "../application/request-context";
import {
  SQSClient,
  SendMessageCommand,
  ReceiveMessageCommand,
  DeleteMessageCommand,
} from "@aws-sdk/client-sqs";
import { z } from "zod";

export async function runStep(
  db: Database,
  job: "simulate" | "reconcile",
  target: number | null = null,
) {
  const { rows } = await db.query<{ data: Record<string, unknown> | null }>(
    "select execution_step($1,$2) as data",
    [job, target],
  );
  if (rows[0].data) logEvent("order." + job, rows[0].data);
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

type Pending = {
  id: string;
  event: { userid: number; id: number; requestId?: string; traceId?: string };
  attempts: number;
};

export async function relay(db: Database, sqs: SQSClient, url: string) {
  // Claim before the network call. After a crash the lease expires and the
  // original deduplication ID is reused. Keep each account's events in order.
  const {
    rows: [event],
  } = await db.query<Pending>(
    `update outbox set lease_until=now()+interval '60 seconds', attempts=attempts+1
     where id=(
       select e.id from outbox e where e.sent is null
       and (e.lease_until is null or e.lease_until<now())
       and not exists(select from outbox older where older.sent is null
         and older.event->>'userid'=e.event->>'userid' and older.id<e.id)
       order by e.id limit 1 for update skip locked
     ) returning id,event,attempts`,
  );
  if (event) {
    await sqs.send(
      new SendMessageCommand({
        QueueUrl: url,
        MessageGroupId: String(event.event.userid),
        MessageDeduplicationId: String(event.id),
        MessageBody: JSON.stringify(event.event),
      }),
    );
    await db.query("update outbox set sent=now() where id=$1 and attempts=$2", [
      event.id,
      event.attempts,
    ]);
    logEvent("order.published", {
      requestId: event.event.requestId,
      traceId: event.event.traceId,
      orderId: event.event.id,
      eventId: event.id,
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
