import { Database } from "../application/reads";
import {
  SQSClient,
  SendMessageCommand,
  ReceiveMessageCommand,
  DeleteMessageCommand,
} from "@aws-sdk/client-sqs";
export async function relay(db: Database, sqs: SQSClient, url: string) {
  const event = (
    await db.query(
      "select * from outbox where sent is null order by id limit 1",
    )
  ).rows[0];
  if (event) {
    await sqs.send(
      new SendMessageCommand({
        QueueUrl: url,
        MessageGroupId: String(event.event.userid),
        MessageDeduplicationId: String(event.id),
        MessageBody: JSON.stringify(event.event),
      }),
    );
    await db.query("update outbox set sent=now() where id=$1", [event.id]);
  }
  const { Messages } = await sqs.send(
    new ReceiveMessageCommand({
      QueueUrl: url,
      MaxNumberOfMessages: 10,
      WaitTimeSeconds: 1,
    }),
  );
  for (const msg of Messages ?? []) {
    await db.query("select reconcile($1)", [JSON.parse(msg.Body!).id]);
    await sqs.send(
      new DeleteMessageCommand({
        QueueUrl: url,
        ReceiptHandle: msg.ReceiptHandle,
      }),
    );
  }
}
export function interval(task: () => Promise<unknown>, ms: number) {
  const run = async () => {
    try {
      await task();
    } catch (err) {
      console.error(
        "Worker failed",
        err instanceof Error ? err.name : "unknown",
      );
    } finally {
      setTimeout(run, ms);
    }
  };
  void run();
}
