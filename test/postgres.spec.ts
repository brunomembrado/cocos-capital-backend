import { executionStep } from "../src/adapters/postgres/jobs";
import { simulate } from "../src/domain/execution";
import { venueCommands, reports } from "../src/adapters/postgres/schema";
import { eq } from "drizzle-orm";
import { database } from "./database";
import { PostgresReads, PostgresAccess, audit } from "../src/adapters/postgres";
import { PostgresUnitOfWork } from "../src/adapters/postgres/unit-of-work";
import { PlaceOrder } from "../src/application/place-order";
import { Trading } from "../src/application/trading";
import { runStep } from "../src/adapters/worker";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const { db, pool } = database("trading");
const trading = new Trading(new PlaceOrder(new PostgresUnitOfWork(db)));
const reads = new PostgresReads(db, db);
const buy = { side: "BUY", type: "MARKET", size: 4, ticker: "PAMP" };
const submit = (key: string, body = buy) => trading.submit(1, 1, key, body);
const tick = async () => {
  await pool.query(
    "update orders set updated=now()-interval '3 seconds' where version=2",
  );
  await runStep(db, "simulate");
  await runStep(db, "reconcile");
};
test("only catalog queries can use the replica", async () => {
  const replicaPool = new Pool({ database: "trading" });
  const spy = jest.spyOn(replicaPool, "query");
  const api = new PostgresReads(db, drizzle(replicaPool));
  try {
    expect((await api.search("PAMP"))[0].ticker).toBe("PAMP");
    expect((await api.quote("PAMP")).close).toBe("925.85");
    expect(await api.orders(1, 1, 100)).toHaveLength(11);
    expect((await api.portfolio(1, 1))?.available).toBe("627500.00");
    expect(spy).toHaveBeenCalledTimes(2);
  } finally {
    await replicaPool.end();
  }
});
test("account mapping, scoped tickets and unknown accounts", async () => {
  const auth = new PostgresAccess(db);
  await auth.check();
  expect(await auth.userForSubject("missing")).toBeUndefined();
  await pool.query("insert into identities values('sub',1)");
  expect(await auth.userForSubject("sub")).toBe(1);
  expect(await reads.portfolio(999, 1)).toBeUndefined();
  expect(await reads.issue(999, 1)).toBeUndefined();
  const ticket = await reads.issue(1, 1);
  expect(await reads.consume(ticket!.token)).toEqual({ userid: 1, version: 1 });
  expect(await reads.consume(ticket!.token)).toBeUndefined();
  await expect(trading.submit(999, 1, "bad", buy)).rejects.toMatchObject({
    reason: "not_found",
  });
});
test("a failure after booking rolls back order, ledger, fills, balances and outbox", async () => {
  const before = await reads.portfolio(1, 1);
  await pool.query(
    "alter table requests add constraint force_failure check (key <> 'rollback')",
  );
  await expect(submit("rollback")).rejects.toThrow();
  expect(await reads.portfolio(1, 1)).toEqual(before);
  expect(await reads.orders(1, 1, 100)).toHaveLength(11);
  expect((await pool.query("select * from outbox")).rowCount).toBe(0);
  expect(
    (await pool.query("select * from fills where id like 'market-%'")).rowCount,
  ).toBe(0);
  expect(await audit(db)).toBe(0);
});
test("account lock serializes overspend and duplicate deliveries", async () => {
  const results = await Promise.all(
    ["one", "two"].map((key) => submit(key, { ...buy, size: 500 })),
  );
  expect(results.map((r) => r.status).sort()).toEqual(["FILLED", "REJECTED"]);
  const first = await submit("retry");
  expect(await submit("retry")).toEqual(first);
  expect((await reads.order(1, 1, first.id)).status).toBe("FILLED");
  expect((await submit("sale", { ...buy, side: "SELL" })).status).toBe(
    "FILLED",
  );
  expect(
    (await submit("empty", { ...buy, ticker: "HARG", side: "SELL" })).status,
  ).toBe("REJECTED");
  expect(await audit(db)).toBe(0);
});
test("limit order can rest then cancel, partial fills balance exactly", async () => {
  await tick();
  const limit = await trading.submit(1, 2, "rest", {
    ...buy,
    type: "LIMIT",
    price: "10",
  });
  await tick();
  await tick();
  expect((await reads.order(1, 2, limit.id)).status).toBe("NEW");
  await trading.submit(1, 2, "cancel", {}, limit.id);
  await tick();
  expect((await reads.order(1, 2, limit.id)).status).toBe("CANCELLED");
  const market = await trading.submit(1, 2, "market", buy);
  await tick();
  await tick();
  expect((await reads.fills(1, market.id)).map((row) => row.qty)).toEqual([
    2, 2,
  ]);
  expect(await audit(db)).toBe(0);
});

test("saga keeps the reservation after a lost venue response and cancels only the remainder", async () => {
  await pool.query("update orders set updated=now() where version=2");
  await pool.query("update worker_health set seen_at=now()");
  const before = await reads.portfolio(1, 2);
  const order = await trading.submit(1, 2, "saga-venue", buy);
  await pool.query(
    "update orders set updated=now()-interval '2 seconds' where id=$1",
    [order.id],
  );

  const execute = jest
    .fn(async (request: import("../src/application/venue").VenueRequest) => {
      const result = simulate(request.order, request.close);
      return result && { ...result, id: request.key };
    })
    .mockImplementationOnce(async () => {
      throw Error("Response lost");
    });
  await expect(
    executionStep(db, "simulate", null, { execute }),
  ).rejects.toThrow("Response lost");
  expect(
    await db.select().from(reports).where(eq(reports.orderid, order.id)),
  ).toHaveLength(0);
  expect((await reads.portfolio(1, 2))!.available).not.toEqual(
    before!.available,
  );
  await trading.submit(1, 2, "saga-cancel", undefined, order.id);
  await db
    .update(venueCommands)
    .set({ retryAt: new Date(0) })
    .where(eq(venueCommands.orderid, order.id));
  let release!: () => void;
  let dispatchStarted!: () => void;
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    dispatchStarted = resolve;
  });
  const delayed = executionStep(db, "simulate", null, {
    async execute(request) {
      const result = await execute(request);
      dispatchStarted();
      await paused;
      return result;
    },
  });
  await started;
  await db
    .update(venueCommands)
    .set({ retryAt: new Date(0) })
    .where(eq(venueCommands.orderid, order.id));
  try {
    await executionStep(db, "simulate", null, { execute });
  } finally {
    release();
    await delayed;
  }
  expect(execute.mock.calls[2][0]).toEqual(execute.mock.calls[0][0]);
  expect(execute.mock.calls[1][0]).toEqual(execute.mock.calls[0][0]);
  await executionStep(db, "reconcile", order.id);
  expect(await reads.order(1, 2, order.id)).toMatchObject({
    status: "CANCEL_PENDING",
    filled: 2,
  });
  await pool.query(
    "update orders set updated=now()-interval '2 seconds' where id=$1",
    [order.id],
  );
  await executionStep(db, "simulate", null, { execute });
  await executionStep(db, "reconcile", order.id);
  expect(await reads.order(1, 2, order.id)).toMatchObject({
    status: "CANCELLED",
    filled: 2,
  });
  expect((await reads.portfolio(1, 2))!.reserved).toEqual(before!.reserved);
  expect(await audit(db)).toBe(0);
});
