import assert from "node:assert/strict";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { Trading } from "./dist/application/trading.js";
import { PlaceOrder } from "./dist/application/place-order.js";
import { PostgresUnitOfWork } from "./dist/adapters/postgres/unit-of-work.js";
import { audit, PostgresReads } from "./dist/adapters/postgres.js";
import { executionStep } from "./dist/adapters/postgres/jobs.js";

assert.equal(process.env.PGHOST, "db");
const client = new pg.Client();
await client.connect();
const db = drizzle(client);
const reads = new PostgresReads(db, db);
const trading = new Trading(new PlaceOrder(new PostgresUnitOfWork(db)));
const limit = {
  ticker: "PAMP",
  type: "LIMIT",
  side: "BUY",
  size: 2,
  price: "1000",
};
const submit = (key, body) => trading.submit(1, 2, key, body);
const position = () => reads.portfolio(1, 2);
try {
  assert.equal(await audit(db), 0);
  assert.equal(
    (
      await client.query(
        "select count(*) from ledger where delta+counterparty<>0",
      )
    ).rows[0].count,
    "0",
  );
  await assert.rejects(client.query("delete from ledger"), /append only/);
  await assert.rejects(submit("deposit", { ...limit, side: "CASH_IN" }), {
    name: "ZodError",
  });
  await client.query("delete from worker_health where name='simulate'");
  await assert.rejects(submit("offline", limit), { reason: "unavailable" });
  assert.equal(
    (
      await submit("correlated-order", {
        ticker: "PAMP",
        size: 4,
        type: "MARKET",
        side: "BUY",
      })
    ).status,
    "PENDING",
  );
  await executionStep(db, "simulate", null);
  await executionStep(db, "reconcile", null);
  const lost = await submit("lost", limit);
  await client.query(
    "update orders set updated=now()-interval '1 minute' where id=$1",
    [lost.id],
  );
  await audit(db);
  assert.equal((await reads.order(1, 2, lost.id)).status, "IN_DOUBT");
  assert.equal(Number((await position()).reserved), 2000);
  await client.query("insert into reports values('late',$1,2,900)", [lost.id]);
  await executionStep(db, "reconcile", lost.id);
  await executionStep(db, "reconcile", lost.id);
  assert.equal((await reads.fills(1, lost.id)).length, 1);
  assert.equal(Number((await position()).reserved), 0);
  const before = Number((await position()).cash);
  const race = await submit("race-order", { ...limit, size: 4 });
  await client.query(
    "insert into reports values('partial-before-cancel',$1,2,900)",
    [race.id],
  );
  await trading.submit(1, 2, "race-cancel", {}, race.id);
  await executionStep(db, "reconcile", race.id);
  assert.equal((await reads.order(1, 2, race.id)).status, "CANCEL_PENDING");
  assert.equal(Number((await position()).reserved), 2000);
  assert.equal(Number((await position()).cash), before - 1800);
  await client.query(
    "insert into reports values('cancel-confirmed',$1,0,900)",
    [race.id],
  );
  await executionStep(db, "reconcile", race.id);
  await executionStep(db, "reconcile", race.id);
  assert.equal((await reads.order(1, 2, race.id)).status, "CANCELLED");
  assert.equal((await reads.fills(1, race.id)).length, 1);
  assert.equal(Number((await position()).reserved), 0);
  assert.equal(Number((await position()).cash), before - 1800);
  assert.equal(await audit(db), 0);
  console.log(
    "PASS · immutable ledger, offline protection, late fills, cancellation and replay",
  );
} finally {
  await client.end();
}
