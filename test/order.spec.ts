import { order } from "../src/domain/order";
const base = { ticker: "pamp", side: "BUY", type: "MARKET" };
test.each([
  { size: 1 },
  { amount: "12.20" },
  { size: 2, type: "LIMIT", price: 10 },
])("valid %p", (fields) =>
  expect(order.parse({ ...base, ...fields }).ticker).toBe("PAMP"),
);
test.each([
  {},
  { amount: 0 },
  { size: 1.2 },
  { size: 2, amount: 2 },
  { size: 1, price: 5 },
  { type: "LIMIT", size: 2 },
  { size: 1, userid: 5 },
])("invalid %p", (fields) =>
  expect(order.safeParse({ ...base, ...fields }).success).toBe(false),
);
