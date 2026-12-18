import { Amount } from "./amount";
import type { Balance } from "./execution";

export type Holding = Balance & {
  ticker: string;
  close: string | null;
  previousclose: string | null;
  reserved: string;
};
function performance(current: string | null, reference: string | null) {
  if (current === null || !reference || new Amount(reference).isZero())
    return null;
  return new Amount(current)
    .div(reference)
    .minus(1)
    .mul(100)
    .toDecimalPlaces(4)
    .toNumber();
}

export function portfolio(holdings: Holding[]) {
  const funds = holdings.find((row) => row.ticker === "ARS");
  const cash = new Amount(funds?.qty ?? 0);
  const reserved = new Amount(funds?.reserved ?? 0);
  let total = cash;
  const positions = holdings
    .filter((row) => row.ticker !== "ARS" && !new Amount(row.qty).isZero())
    .map((row) => {
      const quantity = Number(row.qty);
      const value =
        row.close === null ? null : new Amount(row.close).mul(quantity);
      if (value) total = total.plus(value);
      return {
        ticker: row.ticker,
        quantity,
        available: Math.max(0, quantity - Number(row.reserved)),
        reserved: Number(row.reserved),
        anomaly: quantity < 0,
        value: value?.toFixed(2) ?? null,
        returnPct: quantity > 0 ? performance(row.close, row.average) : null,
        dailyPct: performance(row.close, row.previousclose),
      };
    });
  return {
    cash: cash.toFixed(2),
    reserved: reserved.toFixed(2),
    available: cash.minus(reserved).toFixed(2),
    total: positions.some((position) => position.value === null)
      ? null
      : total.toFixed(2),
    positions,
  };
}
