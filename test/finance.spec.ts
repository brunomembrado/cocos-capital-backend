import { Amount } from "../src/domain/amount";
import { portfolio } from "../src/domain/portfolio";
import {
  applyReport,
  assessOrder,
  cancellationState,
  simulate,
} from "../src/domain/execution";
import { transfers, post } from "../src/domain/ledger";
import { availableFunds, withReservations } from "../src/domain/reservations";
import { marketUpdate } from "../src/domain/market";
import {
  PlaceOrder,
  type TradingSession,
} from "../src/application/place-order";
import type { Command } from "../src/application/ports";

const buy = { ticker: "PAMP", side: "BUY", type: "MARKET", size: 4 } as const;
const order = { ...buy, id: 4, price: "10", filled: 0, status: "NEW" };
const report = { id: "a", orderid: 4, qty: 2, price: "10" };

test("integer sizing uses decimal arithmetic and sell risk checks quantity", () => {
  expect(
    assessOrder({ ...buy, size: undefined, amount: "0.30" }, "0.10", "0.30"),
  ).toMatchObject({ size: 3, reason: null });
  expect(
    assessOrder({ ...buy, size: undefined, amount: "0.09" }, "0.10", "5")
      .reason,
  ).toBe("ZERO_SIZE");
  expect(assessOrder(buy, null, "5").reason).toBe("NO_PRICE");
  expect(
    assessOrder({ ...buy, size: undefined, amount: "3" }, "0", "5").size,
  ).toBe(0);
  expect(
    assessOrder({ ...buy, side: "SELL", type: "LIMIT", price: "10" }, null, "3")
      .reason,
  ).toBe("INSUFFICIENT_ASSETS");
});
test("venue honors both price limits, accepts better prices and finishes odd quantities", () => {
  const sell = { ...order, side: "SELL", type: "LIMIT" };
  for (const price of [null, "0", "9"])
    expect(simulate(sell, price)).toBeNull();
  expect(simulate({ ...sell, type: "MARKET" }, "9")?.qty).toBe(2);
  expect(simulate({ ...sell, filled: 2, size: 5 }, "12")?.qty).toBe(3);
  expect(simulate({ ...order, status: "CANCEL_PENDING" }, null)?.qty).toBe(0);
  expect(simulate(order, "11")).toBeNull();
});
test("late fills reduce the open hold while cancellation is pending", () => {
  for (const version of [1, 2])
    expect(cancellationState(version, "FILLED")).toBeNull();
  expect(cancellationState(1, "NEW")).toBe("CANCELLED");
  expect(cancellationState(2, "PARTIALLY_FILLED")).toBe("CANCEL_PENDING");
  const pending = { ...order, status: "CANCEL_PENDING" };
  expect(applyReport(pending, report)).toEqual({
    status: "CANCEL_PENDING",
    filled: 2,
  });
  expect(applyReport({ ...pending, filled: 2 }, { ...report, qty: 0 })).toEqual(
    { status: "CANCELLED", filled: 2 },
  );
  expect(applyReport(order, report).status).toBe("PARTIALLY_FILLED");
  expect(applyReport({ ...order, filled: 2 }, report).status).toBe("FILLED");
  for (const invalid of [
    { price: null },
    { price: "11" },
    { price: "0" },
    { qty: 0 },
    { qty: 6 },
    { qty: -1 },
    { orderid: 5 },
  ]) {
    expect(() => applyReport(order, { ...report, ...invalid })).toThrow();
  }
  expect(() => applyReport({ ...order, status: "FILLED" }, report)).toThrow();
});
test("transfers balance and partial sales preserve weighted cost", () => {
  expect(transfers("CASH_IN", 1, 1, 2, "1")).toHaveLength(1);
  expect(transfers("CASH_OUT", 1, 1, 2, "1")[0].delta.toString()).toBe("-2");
  expect(
    transfers("BUY", 2, 1, 2, "1.23").map((t) => t.delta.toString()),
  ).toEqual(["-2.46", "2"]);
  expect(
    transfers("SELL", 2, 1, 2, "1.23").map((t) => t.delta.toString()),
  ).toEqual(["2.46", "-2"]);
  const first = post(undefined, new Amount(2), "5");
  const next = post(first, new Amount(3), "10");
  expect(Number(next.average)).toBe(8);
  expect(post(next, new Amount(-2), "22").average).toBe(next.average);
  expect(post({ qty: "-2", average: "9" }, new Amount(4), "8").average).toBe(
    "8",
  );
});
test("portfolio distinguishes unpriced positions from empty ones and anomalous history", () => {
  const asset = {
    asset: 2,
    ticker: "TEST",
    qty: "5",
    average: "5",
    close: "10",
    previousclose: "8",
    reserved: "0",
  };
  const cash = { ...asset, asset: 1, ticker: "ARS", qty: "100" };
  const sell = { ...order, side: "SELL", instrumentid: 2 };
  expect(availableFunds(2, "5", [sell])).toBe("1");
  expect(availableFunds("ARS", "100", [])).toBe("100");
  const rows = withReservations(
    [cash, asset],
    [sell, { ...sell, side: "BUY" }, { ...sell, side: "BUY", filled: 2 }],
  );
  expect(portfolio(rows)).toMatchObject({
    available: "40.00",
    total: "150.00",
    positions: [{ quantity: 5, available: 1, dailyPct: 25, returnPct: 100 }],
  });
  expect(portfolio(withReservations([asset], [])).reserved).toBe("0.00");
  expect(portfolio([{ ...asset, qty: "0" }]).positions).toEqual([]);
  expect(portfolio([{ ...asset, close: null }]).total).toBeNull();
  expect(
    portfolio([{ ...asset, qty: "-1", previousclose: null }]).positions[0],
  ).toMatchObject({
    anomaly: true,
    available: 0,
    returnPct: null,
    dailyPct: null,
  });
  expect(
    portfolio([{ ...asset, previousclose: "0" }]).positions[0].dailyPct,
  ).toBeNull();
});
test("market feed keeps intraday reference and ignores stale closes and unchanged prices", () => {
  const today = new Date("2026-01-10T12:00:00Z");
  const quote = {
    ticker: "BMA",
    id: 1,
    source: "data912",
    date: "2026-01-10",
    close: "10.00",
    previousclose: "9",
  };
  for (const value of [undefined, -1, 10])
    expect(marketUpdate(quote, value, today)).toEqual([]);
  for (const [date, expected] of [
    [quote.date, "9"],
    ["2026-01-09", "10.00"],
    ["2026-01-01", null],
    [null, null],
  ]) {
    expect(
      marketUpdate({ ...quote, date }, 11, today)[0].price.previousclose,
    ).toBe(expected);
  }
  expect(
    marketUpdate({ ...quote, source: "cocos" }, 11, today)[0].price
      .previousclose,
  ).toBeNull();
});

const command: Command = {
  user: 1,
  version: 1,
  key: "key",
  context: { requestId: "1", traceId: "2" },
  order: buy,
  cancelId: null,
};
function fixture() {
  const session: jest.Mocked<TradingSession> = {
    previous: jest.fn(),
    ready: jest.fn().mockResolvedValue(true),
    instrument: jest.fn().mockResolvedValue({ id: 2, close: "10" }),
    available: jest.fn().mockResolvedValue("100"),
    insert: jest.fn(async (data) => ({
      ...data,
      id: 4,
      datetime: new Date(),
      updated: new Date(),
      filled: 0,
    })),
    findForUpdate: jest.fn(),
    cancel: jest.fn(),
    fill: jest.fn(async (row) => ({ ...row, status: "FILLED" })),
    record: jest.fn(),
  };
  const service = new PlaceOrder({
    withLockedAccount: (_, work) => work(session),
  });
  return {
    session,
    submit: (override: Partial<Command> = {}) =>
      service.execute({ ...command, ...override } as Command),
  };
}
test("place order handles retries, conflicts, offline venue and unknown symbols", async () => {
  const { session, submit } = fixture();
  const result = await submit();
  expect(result.status).toBe("FILLED");
  session.previous
    .mockResolvedValueOnce({ body: [buy, null], result })
    .mockResolvedValueOnce({ body: [], result });
  expect(await submit()).toBe(result);
  await expect(submit()).rejects.toMatchObject({ reason: "conflict" });
  session.ready.mockResolvedValueOnce(false);
  await expect(submit({ version: 2 })).rejects.toMatchObject({
    reason: "unavailable",
  });
  session.instrument.mockResolvedValueOnce(undefined);
  await expect(submit()).rejects.toMatchObject({ reason: "not_found" });
  await expect(
    submit({ order: { ...buy, size: undefined, amount: "99999999999999" } }),
  ).rejects.toMatchObject({ reason: "invalid_order" });
  expect(session.record).toHaveBeenCalledTimes(1);
});
test("only immediate funded orders settle synchronously", async () => {
  const { session, submit } = fixture();
  expect((await submit({ version: 2 })).status).toBe("PENDING");
  expect(
    (await submit({ order: { ...buy, type: "LIMIT", price: "8" } })).status,
  ).toBe("NEW");
  session.available.mockResolvedValueOnce("0");
  expect((await submit({ order: { ...buy, side: "SELL" } })).status).toBe(
    "REJECTED",
  );
  expect(session.available).toHaveBeenLastCalledWith(2);
  expect(session.fill).not.toHaveBeenCalled();
  const cancel = { order: null, cancelId: 4 };
  await expect(submit(cancel)).rejects.toMatchObject({ reason: "not_found" });
  const row = session.insert.mock.results[1].value;
  session.findForUpdate
    .mockResolvedValueOnce({ ...(await row), status: "FILLED" })
    .mockResolvedValueOnce(await row);
  await expect(submit(cancel)).rejects.toMatchObject({ reason: "conflict" });
  session.cancel.mockResolvedValueOnce({ ...(await row), status: "CANCELLED" });
  expect((await submit(cancel)).status).toBe("CANCELLED");
});
