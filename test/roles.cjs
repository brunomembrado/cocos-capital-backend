const assert = require("node:assert/strict");
const { drizzle } = require("drizzle-orm/node-postgres");
const { PlaceOrder } = require("../dist/application/place-order");
const {
  PostgresUnitOfWork,
} = require("../dist/adapters/postgres/unit-of-work");
const { Client } = require("pg");
const {
  PostgresReads,

  PostgresAccess,
  audit,
} = require("../dist/adapters/postgres");
const { runStep, relay } = require("../dist/adapters/worker");
const { ingest } = require("../dist/adapters/cache");
const { broadcast } = require("../dist/adapters/socket");

const denied = (db, sql) => assert.rejects(db.query(sql), { code: "42501" });

function client(name) {
  return new Client({
    user: "cocos_" + name,
    password: process.env["APP_" + name.toUpperCase() + "_PASSWORD"],
    statement_timeout: 3000,
  });
}

async function test() {
  assert.equal(process.env.PGHOST, "127.0.0.1");
  assert.equal(process.env.PGDATABASE, "cocos_roles_test");
  const clients = {};
  try {
    for (const name of [
      "read",
      "trading",
      "socket",
      "execution",
      "simulator",
      "market",
    ]) {
      const db = client(name);
      await db.connect();
      clients[name] = db;
      for (const sql of [
        "select email from users",
        "delete from ledger",
        "delete from fills",
        "update ledger set delta=0",
        "update orders set price=0",
        "update users set email='bad'",
        "create table public.shadow(id integer)",
      ])
        await denied(db, sql);
      if (!["execution", "trading"].includes(name)) {
        await denied(db, "update balances set qty=0");
        await denied(db, "insert into fills(id) values('bad')");
      }
      if (!["execution", "simulator"].includes(name))
        await denied(db, "update worker_health set seen_at=now()");
      if (name !== "trading")
        await denied(db, "insert into orders(size) values(1)");
      if (name !== "execution")
        await denied(db, "update reports set applied=now()");
      if (name !== "market")
        await denied(db, "insert into marketdata(close) values(100)");
      if (!["execution", "socket"].includes(name))
        await denied(db, "delete from tickets");
    }
    const { read, trading, socket, execution, simulator, market } =
      Object.fromEntries(
        Object.entries(clients).map(([name, client]) => [
          name,
          drizzle(client),
        ]),
      );
    await denied(clients.simulator, "insert into ledger(delta) values(1)");
    await denied(clients.read, "select * from sockets");
    await denied(clients.trading, "delete from orders");
    await denied(clients.market, "select * from balances");
    await denied(clients.socket, "select * from identities");
    await denied(clients.execution, "update outbox set event='{}'");
    await denied(clients.execution, "insert into reports(id) values('bad')");
    for (const db of [read, trading])
      await new PostgresAccess(db).userForSubject("test");
    const reads = new PostgresReads(read, read);
    assert.equal((await reads.search("PAMP"))[0].ticker, "PAMP");
    assert.ok((await reads.portfolio(1, 1)).available);
    const { token } = await reads.issue(1, 1);
    const redeem = new PostgresReads(socket, socket);
    assert.deepEqual(await redeem.consume(token), { userid: 1, version: 1 });
    assert.equal(await redeem.consume(token), undefined);
    await clients.socket.query(
      "insert into sockets(connection,userid,version,channel) values('ws',1,1,'portfolio')",
    );

    await ingest(market, { del: async () => {} }, async () =>
      Response.json([{ symbol: "PAMP", c: 4321 }]),
    );
    assert.equal((await reads.quote("PAMP")).close, "4321.00");
    await runStep(execution, "reconcile");
    await runStep(simulator, "simulate");
    const place = (version) =>
      new PlaceOrder(new PostgresUnitOfWork(trading)).execute({
        user: 1,
        version,
        key: "order",
        cancelId: null,
        order: { ticker: "PAMP", size: 2, type: "MARKET", side: "BUY" },
        context: { requestId: "roles", traceId: "a".repeat(32) },
      });
    const first = await place(1);
    assert.equal((await reads.order(1, 1, first.id)).status, "FILLED");
    const second = await place(2);
    assert.equal(second.status, "PENDING");

    // Exercise the worker's real outbox claim with a local SQS transport.
    const messages = [];
    const queue = {
      send: async ({ input }) => {
        if (input.MessageBody) messages.push(JSON.parse(input.MessageBody));
        return {};
      },
    };
    const other = client("execution");
    await other.connect();
    clients.other = other;
    await other.query("begin");
    await other.query("select id from outbox order by id limit 1 for update");
    // Must skip the locked row without overtaking the earlier event for this account.
    await relay(execution, queue, "local");
    assert.deepEqual(messages, []);
    await other.query("rollback");
    await relay(execution, queue, "local");
    assert.deepEqual(
      messages.map((m) => m.id),
      [first.id],
    );
    await relay(execution, queue, "local");
    assert.equal(messages[1].id, second.id);

    await new Promise((resolve) => setTimeout(resolve, 1100));
    await runStep(simulator, "simulate");
    await runStep(execution, "reconcile", second.id);
    assert.equal((await reads.fills(1, second.id)).length, 1);
    assert.equal(await audit(execution), 0);
    const sent = [];
    await broadcast(execution, {
      send: async ({ input }) => sent.push(input.ConnectionId),
    });
    assert.deepEqual(sent, ["ws"]);
    await clients.socket.query("delete from sockets where connection='ws'");
    console.log("Six runtime roles passed PostgreSQL grants and denial checks");
  } finally {
    await Promise.all(Object.values(clients).map((db) => db.end()));
  }
}
test().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
