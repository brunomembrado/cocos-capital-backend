const assert = require("node:assert/strict");
const { Client } = require("pg");
const {
  PostgresReads,
  PostgresTrading,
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
        "update balances set qty=0",
        "delete from ledger",
        "insert into fills(id) values('bad')",
        "update orders set status='FILLED'",
        "update worker_health set seen_at=now()",
        "select trade(1,1,'bad','{}',null)",
        "select reconcile()",
        "select simulate()",
        "create table public.shadow(id integer)",
      ])
        await denied(db, sql);
      if (name !== "trading")
        await denied(
          db,
          "select submit_command(1,1,'bad','{}',null,'req','trace')",
        );
      if (name !== "execution") await denied(db, "select audit()");
      if (name !== "market")
        await denied(db, "insert into marketdata(close) values(100)");
      if (name !== "socket") await denied(db, "delete from tickets");
    }
    const { read, trading, socket, execution, simulator, market } = clients;
    await denied(simulator, "select execution_step('reconcile')");
    await denied(execution, "select execution_step('simulate')");
    await denied(read, "select * from sockets");
    await denied(trading, "select * from orders");
    await denied(market, "select portfolio(1,1)");
    await denied(socket, "select * from identities");
    await denied(execution, "update outbox set event='{}'");
    await denied(execution, "insert into reports(id) values('bad')");

    for (const db of [read, trading])
      await new PostgresAccess(db).userForSubject("test");
    const reads = new PostgresReads(read, read);
    assert.equal((await reads.search("PAMP"))[0].ticker, "PAMP");
    assert.ok((await reads.portfolio(1, 1)).available);
    const { token } = await reads.issue(1, 1);
    const redeem = new PostgresReads(socket, socket);
    assert.deepEqual(await redeem.consume(token), { userid: 1, version: 1 });
    assert.equal(await redeem.consume(token), undefined);
    await socket.query(
      "insert into sockets(connection,userid,version,channel) values('ws',1,1,'portfolio')",
    );

    await ingest(market, { del: async () => {} }, async () =>
      Response.json([{ symbol: "PAMP", c: 4321 }]),
    );
    assert.equal((await reads.quote("PAMP")).close, "4321.00");
    await runStep(execution, "reconcile");
    await runStep(simulator, "simulate");
    const place = (version) =>
      new PostgresTrading(trading).execute({
        user: 1,
        version,
        key: "order",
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
    await socket.query("delete from sockets where connection='ws'");
    console.log("Six runtime roles passed PostgreSQL grants and denial checks");
  } finally {
    await Promise.all(Object.values(clients).map((db) => db.end()));
  }
}
test().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
