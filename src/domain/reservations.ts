import { Amount } from "./amount";
type Hold = {
  side: string;
  price: string | null;
  size: number;
  filled: number;
  instrumentid: number;
};
function reservedAmounts(orders: Hold[]) {
  const holds = new Map<number | "ARS", Amount>();
  for (const order of orders) {
    // Settled units already changed the ledger. Reserving them again would double-charge the account.
    const remaining = order.size - order.filled;
    const buy = order.side === "BUY";
    const asset = buy ? "ARS" : order.instrumentid;
    const reserved = buy
      ? new Amount(order.price!).mul(remaining)
      : new Amount(remaining);
    holds.set(asset, reserved.plus(holds.get(asset) ?? 0));
  }
  return holds;
}

export function withReservations<T extends { ticker: string; asset: number }>(
  rows: T[],
  orders: Hold[],
) {
  const holds = reservedAmounts(orders);
  return rows.map((row) => ({
    ...row,
    reserved:
      holds.get(row.ticker === "ARS" ? "ARS" : row.asset)?.toString() ?? "0",
  }));
}

export function availableFunds(
  asset: number | "ARS",
  quantity: string,
  orders: Hold[],
) {
  const reserved = reservedAmounts(orders).get(asset) ?? 0;
  return new Amount(quantity).minus(reserved).toString();
}
