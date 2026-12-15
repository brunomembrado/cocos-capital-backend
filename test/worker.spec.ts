import { relay, interval } from "../src/adapters/worker";
test("deliver and ack only after reconciliation", async () => {
  const db = {
      query: jest
        .fn()
        .mockResolvedValueOnce({ rows: [{ id: 1, event: { userid: 2 } }] })
        .mockResolvedValue({ rows: [] }),
    },
    sqs: any = {
      send: jest
        .fn()
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({ Messages: [{ Body: '{"id":1}' }] })
        .mockResolvedValue({}),
    };
  await relay(db, sqs, "url");
  await relay(db, sqs, "url");
  expect(db.query).toHaveBeenCalledWith("select reconcile($1)", [1]);
  expect(sqs.send).toHaveBeenCalledTimes(4);
});
test("poller survives failures", async () => {
  jest.useFakeTimers();
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  const task = jest
    .fn()
    .mockRejectedValueOnce(Error())
    .mockRejectedValueOnce("bad")
    .mockResolvedValue(null);
  interval(task, 100);
  await jest.advanceTimersByTimeAsync(210);
  expect(log).toHaveBeenCalledTimes(2);
  log.mockRestore();
  jest.useRealTimers();
});
