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
