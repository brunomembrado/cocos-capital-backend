import { SQSClient } from "@aws-sdk/client-sqs";
import { relay, interval, runStep } from "../src/adapters/worker";

const output = jest.spyOn(console, "log").mockImplementation(() => {});
afterEach(() => jest.clearAllMocks());
afterAll(() => output.mockRestore());

test("lease outbox row, correlate FIFO send and acknowledge after reconciliation", async () => {
  const event = { userid: 2, id: 3, requestId: "abc", traceId: "a".repeat(32) };
  const db = {
      query: jest
        .fn()
        .mockResolvedValueOnce({ rows: [{ id: "1", event, attempts: 2 }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ data: { orderId: 3 } }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValue({ rows: [{ data: null }] }),
    },
    send = jest
      .fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({
        Messages: [{ Body: JSON.stringify(event), ReceiptHandle: "handle" }],
      })
      .mockResolvedValue({}),
    sqs = { send } as unknown as SQSClient;
  await relay(db, sqs, "url");
  await relay(db, sqs, "url");
  await runStep(db, "simulate");
  expect(db.query).toHaveBeenCalledWith(
    "select execution_step($1,$2) as data",
    ["reconcile", 3],
  );
  expect(send.mock.calls[0][0].input).toMatchObject({
    MessageDeduplicationId: "1",
    MessageGroupId: "2",
  });
  expect(send.mock.calls[2][0].input.ReceiptHandle).toEqual("handle");
  expect(send).toHaveBeenCalledTimes(4);
  expect(output.mock.calls.map(([line]) => JSON.parse(line).event)).toEqual([
    "order.published",
    "order.reconcile",
    "order.consumed",
  ]);
  expect(JSON.parse(output.mock.calls[2][0])).toMatchObject({
    requestId: event.requestId,
    traceId: event.traceId,
  });
});

test("failed reconciliation leaves the message for redelivery", async () => {
  const query = jest
    .fn()
    .mockResolvedValueOnce({ rows: [] })
    .mockRejectedValueOnce(Error("unavailable"));
  const send = jest
    .fn()
    .mockResolvedValue({ Messages: [{ Body: '{"id":5}' }] });
  await expect(
    relay({ query }, { send } as unknown as SQSClient, "url"),
  ).rejects.toThrow("unavailable");
  expect(send).toHaveBeenCalledTimes(1);
});

test("poller survives failures without exposing error details", async () => {
  jest.useFakeTimers();
  const task = jest
    .fn()
    .mockRejectedValueOnce(Error("secret"))
    .mockResolvedValue(null);
  interval(task, 100);
  await jest.advanceTimersByTimeAsync(210);
  expect(task).toHaveBeenCalledTimes(3);
  expect(output).toHaveBeenCalledTimes(1);
  expect(output.mock.calls[0][0]).not.toContain("secret");
  jest.useRealTimers();
});
