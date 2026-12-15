import { api } from "../src/adapters/api";
import { identity } from "../src/adapters/auth";
import { Reads } from "../src/application/reads";
import { Cache } from "../src/adapters/cache";
import { EventEmitter } from "node:events";
import { localStream } from "../src/adapters/stream";
import { randomUUID } from "node:crypto";
const r = {
  headers: { "idempotency-key": "abc" },
  params: { v: "v1", ticker: "PAMP", id: "1" },
  query: { q: "banco" },
  body: { ticker: "PAMP", side: "BUY", type: "MARKET", size: 1 },
};
const db = {
  query: jest.fn().mockResolvedValue({
    rows: [{ data: 1, result: 1, userid: 1, version: 1 }],
  }),
};
test("controller contracts", async () => {
  const routes = (write: boolean) =>
    api(
      db,
      new Reads(db, db),
      new Cache({
        get: jest.fn().mockResolvedValue(null),
        set: jest.fn().mockResolvedValue(null),
      }),
      async () => 1,
      write,
    ).map((C) => new C()) as any;
  const [read, health] = routes(false),
    [trade] = routes(true);
  expect(await health.health()).toEqual({ ok: true });
  for (const f of [
    "portfolio",
    "instruments",
    "quotes",
    "orders",
    "single",
    "tickets",
  ])
    expect(await read[f](r)).toBeTruthy();
  await expect(read.executions(r)).rejects.toMatchObject({ status: 404 });
  expect(
    await read.executions({ ...r, params: { v: "v2", id: 1 } }),
  ).toHaveLength(1);
  expect(await trade.submit(r)).toBe(1);
  expect(await trade.submit({ ...r, params: { v: "v1" } })).toBe(1);
  await expect(trade.submit({ ...r, headers: {} })).rejects.toMatchObject({
    status: 400,
  });
  db.query.mockRejectedValueOnce({ code: "P0409", message: "conflict" });
  await expect(trade.submit(r)).rejects.toMatchObject({ status: 409 });
});
test("cloud validates access token and ignores spoofed account", async () => {
  const verify = jest
    .fn()
    .mockResolvedValue({ sub: "A", client_id: "ok", token_use: "access" });
  expect(await identity(db, { MODE: "local" }, verify)(r)).toBe(1);
  expect(
    await identity(
      db,
      { MODE: "local", AWS_EXECUTION_ENV: "ecs", CLIENT_ID: "ok" },
      verify,
    )({ headers: { authorization: "Bearer token", "x-demo-user": "2" } }),
  ).toBe(1);
  expect(verify).toHaveBeenCalledWith("token");
  for (const data of [{}, { sub: "A" }, { sub: "A", token_use: "access" }]) {
    verify.mockResolvedValueOnce(data);
    await expect(
      identity(db, { CLIENT_ID: "ok" }, verify)(r),
    ).rejects.toThrow();
  }
  await expect(identity(db, {}, verify)(r)).rejects.toThrow();
});
test("websocket snapshots, cleanup and failures", async () => {
  jest.useFakeTimers();
  const server = new EventEmitter(),
    events = new EventEmitter(),
    ws = Object.assign(new EventEmitter(), {
      readyState: 1,
      send: jest.fn(),
      close: jest.fn(),
    });
  localStream(server as any, events, db, new Reads(db, db));
  const connect = server.listeners("connection")[0];
  await connect(ws, { url: "/ws" });
  expect(ws.close).toHaveBeenCalledWith(1008);
  const url = "/ws?ticket=" + randomUUID() + "&channel=";
  await connect(ws, { url: url + "portfolio" });
  expect(ws.send).toHaveBeenCalledTimes(1);
  ws.emit("close");
  expect(events.listenerCount("1:1")).toBe(0);
  db.query
    .mockResolvedValueOnce({ rows: [{ userid: 1, version: 1 }] })
    .mockRejectedValueOnce(Error());
  await connect(ws, { url: url + "quote:PAMP" });
  expect(ws.close).toHaveBeenCalledWith(1011);
  jest.advanceTimersByTime(600000);
  ws.readyState = 3;
  await connect(ws, { url: url + "orders" });
  jest.useRealTimers();
});
