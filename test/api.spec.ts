import {
  readController,
  tradingController,
  healthController,
} from "../src/adapters/api";
import {
  PostgresReads,
  PostgresAccess,
  PostgresTrading,
} from "../src/adapters/postgres";
import { withRequestContext } from "../src/application/request-context";
import { Trading } from "../src/application/trading";
import { identity } from "../src/adapters/auth";
import { Reads } from "../src/application/reads";
import { Cache } from "../src/adapters/cache";
import { EventEmitter } from "node:events";
import type { WebSocketServer } from "ws";
import { localStream } from "../src/adapters/stream";
import { randomUUID } from "node:crypto";
const r = {
  headers: { "idempotency-key": "abc" },
  params: { v: "v1", ticker: "PAMP", id: "1" },
  query: { q: "banco" },
  body: { ticker: "PAMP", side: "BUY", type: "MARKET", size: 1 },
};
const receipt = { id: 42, status: "FILLED", price: "123.45" };
const db = {
  query: jest.fn().mockResolvedValue({
    rows: [{ data: receipt, userid: 1, version: 1 }],
  }),
};
const pg = new PostgresReads(db, db);
const access = new PostgresAccess(db);
const authenticate = async () => 1;
const Read = readController(
  new Reads(
    pg,
    new Cache({
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(null),
    }),
  ),
  authenticate,
);
const Health = healthController(access);
const Trade = tradingController(
  new Trading(new PostgresTrading(db)),
  authenticate,
);
const read = new Read();
const trade = new Trade();

test("query controllers scope resources to account and version", async () => {
  expect(await new Health().health()).toEqual({ ok: true });
  for (const f of [
    "portfolio",
    "instruments",
    "quotes",
    "orders",
    "single",
    "tickets",
  ] as const)
    expect(await read[f](r)).toBeTruthy();
  await expect(read.executions(r)).rejects.toMatchObject({ status: 404 });
  expect(
    await read.executions({ ...r, params: { v: "v2", id: 1 } }),
  ).toHaveLength(1);
  db.query.mockResolvedValueOnce({ rows: [] });
  await expect(read.portfolio(r)).rejects.toMatchObject({ status: 404 });
  db.query.mockResolvedValueOnce({ rows: [] });
  await expect(read.tickets(r)).rejects.toMatchObject({ status: 404 });
  await expect(
    read.portfolio({ ...r, params: { v: "v3" } }),
  ).rejects.toMatchObject({ status: 400 });
});

test("place and cancel commands share HTTP correlation with SQL and structured receipts", async () => {
  const logs = jest.spyOn(console, "log").mockImplementation(() => {});
  const context = { requestId: randomUUID(), traceId: "1".repeat(32) };
  try {
    await withRequestContext(context, async () => {
      expect(await trade.submit({ ...r, params: { v: "v1" } })).toEqual(
        receipt,
      );
      expect(db.query).toHaveBeenLastCalledWith(
        "select submit_command($1,$2,$3,$4,$5,$6,$7) as data",
        [1, 1, "abc", r.body, null, context.requestId, context.traceId],
      );
      expect(await trade.submit(r)).toEqual(receipt);
      expect(db.query).toHaveBeenLastCalledWith(
        expect.stringContaining("submit_command"),
        [1, 1, "abc", null, 1, context.requestId, context.traceId],
      );
    });
    for (const [line] of logs.mock.calls) {
      expect(JSON.parse(line)).toMatchObject({
        ...context,
        event: "order.receipt",
        orderId: 42,
        version: 1,
        status: "FILLED",
      });
      expect(line).not.toMatch(/price|123\.45|PAMP/);
    }
    expect(logs).toHaveBeenCalledTimes(2);
  } finally {
    logs.mockRestore();
  }
  await expect(trade.submit({ ...r, headers: {} })).rejects.toMatchObject({
    status: 400,
  });
});

test("translate known command failures and keep infrastructure errors private", async () => {
  for (const [code, status] of [
    ["P0404", 404],
    ["P0409", 409],
    ["P0422", 422],
    ["P0503", 503],
  ] as const) {
    db.query.mockRejectedValueOnce(
      Object.assign(new Error("private"), { code }),
    );
    await expect(trade.submit(r)).rejects.toMatchObject({
      status,
      message: expect.not.stringContaining("private"),
    });
  }
  for (const error of [
    new Error("connection failed"),
    Object.assign(new Error("unknown"), { code: "08006" }),
  ]) {
    db.query.mockRejectedValueOnce(error);
    await expect(trade.submit(r)).rejects.toBe(error);
  }
});
test("cloud validates access token and ignores spoofed account", async () => {
  const verify = jest.fn().mockResolvedValue({
    sub: "A",
    client_id: "ok",
    token_use: "access",
    scope: "openid trading/access",
  });
  expect(await identity(access, { MODE: "local" }, verify)(r)).toBe(1);
  expect(
    await identity(
      access,
      { MODE: "local", AWS_EXECUTION_ENV: "ecs", CLIENT_ID: "ok" },
      verify,
    )({ headers: { authorization: "Bearer token", "x-demo-user": "2" } }),
  ).toBe(1);
  expect(verify).toHaveBeenCalledWith("token");
  for (const data of [
    {},
    { sub: "A" },
    { sub: "A", token_use: "access" },
    { sub: "A", token_use: "access", client_id: "ok" },
    {
      sub: "A",
      token_use: "access",
      client_id: "ok",
      scope: "trading/access-other",
    },
  ]) {
    verify.mockResolvedValueOnce(data);
    await expect(
      identity(access, { CLIENT_ID: "ok" }, verify)(r),
    ).rejects.toThrow();
  }
  await expect(identity(access, {}, verify)(r)).rejects.toThrow();
  db.query.mockResolvedValueOnce({ rows: [] });
  await expect(
    identity(access, { CLIENT_ID: "ok" }, verify)(r),
  ).rejects.toMatchObject({ status: 401 });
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
  localStream(server as unknown as WebSocketServer, events, pg);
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
