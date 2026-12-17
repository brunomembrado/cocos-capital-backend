import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
const records = readFileSync(0, "utf8")
  .split("\n")
  .filter((line) => line.includes('"requestId":"demo-order-42"'))
  .map((line) => JSON.parse(line));
const find = (event, status) => {
  const row = records.find((r) => r.event === event && r.status === status);
  assert.ok(row, `Missing ${event} ${status}`);
  return row;
};
for (const row of records) {
  assert.equal(row.traceId, "901da9cffc8e47208956cdfe94453f17");
  for (const field of [
    "userid",
    "email",
    "key",
    "body",
    "token",
    "price",
    "headers",
    "eventBody",
  ]) {
    assert.ok(!(field in row));
  }
}
assert.equal(find("http.request", 201).service, "trading");
const report = find("order.simulate", "REPORTED");
assert.equal(find("order.receipt", "PENDING").orderId, report.orderId);
assert.equal(report.service, "simulator");
for (const status of ["PARTIALLY_FILLED", "FILLED"]) {
  const applied = find("order.reconcile", status);
  assert.equal(applied.service, "execution");
  assert.equal(applied.orderId, report.orderId);
}
console.log(
  "PASS · HTTP request and trace IDs preserved through simulated fills and reconciliation",
);
