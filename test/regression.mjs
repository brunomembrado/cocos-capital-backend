import { checkContract, assertAllExercised } from "./contracts.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
assert.match(
  process.env.COMPOSE_PROJECT_NAME ?? "",
  /^cocoscheck[0-9]+$/,
  "Run pnpm e2e to use a disposable database",
);
const traceId = "901da9cffc8e47208956cdfe94453f17";
const requestId = "demo-order-42";
const read = "http://127.0.0.1:" + process.env.READ_PORT;
const write = "http://127.0.0.1:" + process.env.TRADE_PORT;
async function call(
  path,
  body,
  key = randomUUID(),
  status = body ? 201 : 200,
  user = 1,
  correlate = false,
) {
  const res = await fetch(
    (body && !path.endsWith("tickets") ? write : read) + "/api/" + path,
    {
      method: body ? "POST" : "GET",
      headers: {
        ...(correlate
          ? {
              "x-request-id": requestId,
              traceparent: "00-" + traceId + "-0123456789abcdef-01",
            }
          : {}),
        "content-type": "application/json",
        "x-demo-user": String(user),
        "idempotency-key": key,
      },
      body: JSON.stringify(body),
    },
  );
  assert.match(res.headers.get("x-request-id"), /^[a-zA-Z0-9_-]{1,64}$/);
  assert.match(res.headers.get("x-trace-id"), /^[a-f0-9]{32}$/);
  if (correlate) {
    assert.equal(res.headers.get("x-request-id"), requestId);
    assert.equal(res.headers.get("x-trace-id"), traceId);
  }
  const result = await res.json();
  assert.equal(res.status, status, JSON.stringify(result));
  if (res.ok) checkContract(path, body ? "post" : "get", result);
  return result;
}
for (const host of [read, write]) {
  for (let i = 0; i < 60; i++) {
    if (
      await fetch(host + "/health")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await sleep(500);
  }
}
await call("v1/portfolio", undefined, undefined, 404, 123456);
const base = await call("v1/portfolio");
assert.deepEqual(
  [base.cash, base.reserved, base.available, base.total],
  ["753000.00", "125500.00", "627500.00", "889756.00"],
);
assert.deepEqual(
  base.positions.map((p) => p.quantity),
  [-10, 500, 40],
);
for (const [q, t] of [
  ["pamp", "PAMP"],
  ["Holcim (Argentina) S.A.", "HARG"],
  ["banco macro", "BMA"],
  ["compania", "INTR"],
])
  assert.equal(
    (await call("v1/instruments?q=" + encodeURIComponent(q)))[0].ticker,
    t,
  );
const ticket = await call("v1/tickets", {});
const ws = new WebSocket(
  read.replace("http", "ws") + "/ws?channel=portfolio&ticket=" + ticket.token,
  { handshakeTimeout: 3000 },
);
const message = async () =>
  JSON.parse(
    (
      await once(ws, "message", { signal: AbortSignal.timeout(5000) })
    )[0].toString(),
  ).data;
assert.deepEqual(await message(), base);
const buy = { type: "MARKET", side: "BUY", ticker: "PAMP", size: 500 },
  key = randomUUID();
const changed = message();
const batch = await Promise.all(
  Array.from({ length: 10 }, () => call("v1/orders", buy, key)),
);
assert.equal(new Set(batch.map((x) => x.id)).size, 1);
assert.equal(batch[0].status, "FILLED");
assert.equal((await changed).available, "164575.00");
ws.close();
await call("v1/orders", { ...buy, size: 2 }, key, 409);
await call("v1/orders/" + batch[0].id, undefined, undefined, 404, 2);
await call("v1/orders", { ...buy, amount: 1000 }, undefined, 400);
const race = async (body) =>
  assert.deepEqual(
    (await Promise.all([call("v1/orders", body), call("v1/orders", body)]))
      .map((x) => x.status)
      .sort(),
    ["FILLED", "REJECTED"],
  );
await race({ ...buy, size: 150 });
await race({ ...buy, side: "SELL", size: 500 });
assert.equal(
  (await call("v1/orders", { ...buy, ticker: "PGR" })).reason,
  "NO_PRICE",
);
assert.equal(
  (await call("v1/orders", { ...buy, ticker: "BMA", side: "SELL", size: 1 }))
    .status,
  "REJECTED",
);
const beforeLimit = await call("v1/portfolio");
const expensive = await call("v1/orders", {
  ...buy,
  type: "LIMIT",
  price: "99999999999999.99",
});
assert.equal(expensive.status, "REJECTED");
assert.equal(expensive.price, "99999999999999.99");
assert.equal((await call("v1/orders/" + expensive.id)).status, "REJECTED");
assert.deepEqual(await call("v1/portfolio"), beforeLimit);
const limit = await call("v1/orders", {
  ...buy,
  size: undefined,
  amount: "105.30",
  type: "LIMIT",
  price: 10,
});
assert.equal(limit.size, 10);
assert.equal(limit.status, "NEW");
assert.equal((await call("v1/portfolio")).reserved, "125600.00");
assert.equal(
  (await call("v1/orders/" + limit.id + "/cancel", {})).status,
  "CANCELLED",
);
await call("v1/orders/" + limit.id + "/cancel", {}, undefined, 409);
assert.deepEqual(await call("v1/portfolio"), beforeLimit);
const byAmount = await call("v1/orders", {
  ...buy,
  size: undefined,
  amount: "10000.00",
});
assert.deepEqual(
  [byAmount.size, byAmount.price, byAmount.status],
  [10, "925.85", "FILLED"],
);
const v2 = await call(
  "v2/orders",
  { ...buy, size: 4 },
  "correlated-order",
  201,
  1,
  true,
);
assert.equal(v2.status, "PENDING");
const path = "v2/orders/" + v2.id;
for (let i = 0; i < 60; i++) {
  if ((await call(path)).status === "FILLED") break;
  await sleep(250);
}
assert.deepEqual(
  (await call(path + "/fills")).map((f) => f.qty),
  [2, 2],
);
assert.equal((await call("v2/portfolio")).available, "996296.60");
console.log(
  "PASS · seed, search, WS, isolation, retries, races, holds and partial fills",
);
const sellLimit = await call("v2/orders", {
  ...buy,
  side: "SELL",
  size: 2,
  type: "LIMIT",
  price: 10000,
});
const cancelPath = "v2/orders/" + sellLimit.id;
assert.equal((await call(cancelPath + "/cancel", {})).status, "CANCEL_PENDING");
for (let i = 0; i < 60; i++) {
  if ((await call(cancelPath)).status === "CANCELLED") break;
  await sleep(250);
}
assert.equal((await call(cancelPath)).status, "CANCELLED");
assert.equal((await call("v2/portfolio")).positions[0].available, 4);
console.log("PASS · asynchronous cancellation releases shares");

for (const v of ["v1", "v2"]) {
  await call(v + "/orders");
  await call(v + "/instruments?q=YPF");
  await call(v + "/quotes/PAMP");
  await call(v + "/tickets", {});
}
assertAllExercised();
