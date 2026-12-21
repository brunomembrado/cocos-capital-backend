import { Amount } from "./amount";
import type { OrderInput } from "./order";

// A timeout or cancellation request still ties up assets until the venue confirms the outcome.
export const openStates = [
  "PENDING",
  "NEW",
  "PARTIALLY_FILLED",
  "CANCEL_PENDING",
  "IN_DOUBT",
];

export type ExecutionOrder = {
  id: number;
  type: string;
  side: string;
  status: string;
  price: string | null;
  size: number;
  filled: number;
};
export type Report = {
  id: string;
  orderid: number;
  qty: number;
  price: string | null;
};
export type Balance = { qty: string; average: string };

export function assessOrder(
  input: OrderInput,
  close: string | null,
  available: string,
) {
  const price = input.type === "LIMIT" ? input.price! : close;
  if (!price || new Amount(price).lte(0))
    return { reason: "NO_PRICE", price, size: input.size ?? 0 };

  const size =
    input.size ?? new Amount(input.amount!).divToInt(price).toNumber();
  const required =
    input.side === "BUY" ? new Amount(price).mul(size) : new Amount(size);
  if (size === 0) return { reason: "ZERO_SIZE", size, price };
  if (new Amount(available).lt(required))
    return { reason: "INSUFFICIENT_ASSETS", size, price };
  return { reason: null, size, price };
}

export function cancellationState(version: number, status: string) {
  if (version === 1) return status === "NEW" ? "CANCELLED" : null;
  return ["NEW", "PENDING", "PARTIALLY_FILLED"].includes(status)
    ? "CANCEL_PENDING"
    : null;
}

function crosses(order: ExecutionOrder, price: string) {
  if (order.side === "BUY") return new Amount(price).lte(order.price!);
  return order.type === "MARKET" || new Amount(price).gte(order.price!);
}

export function simulate(
  order: ExecutionOrder,
  close: string | null,
): Report | null {
  const id = "sim-" + order.id + "-" + order.filled;
  if (order.status === "CANCEL_PENDING")
    return { id, orderid: order.id, qty: 0, price: close };
  if (!close || new Amount(close).lte(0) || !crosses(order, close)) return null;
  const qty =
    order.filled === 0
      ? Math.max(1, Math.floor(order.size / 2))
      : order.size - order.filled;
  return { id, orderid: order.id, qty, price: close };
}

export function applyReport(order: ExecutionOrder, report: Report) {
  if (!openStates.includes(order.status) || order.id !== report.orderid)
    throw Error("Unexpected report");
  if (report.qty === 0) {
    if (!["CANCEL_PENDING", "IN_DOUBT"].includes(order.status))
      throw Error("Unexpected cancellation");
    return { status: "CANCELLED", filled: order.filled };
  }
  const filled = order.filled + report.qty;
  if (report.qty < 0 || filled > order.size) throw Error("Invalid fill size");
  if (
    !report.price ||
    new Amount(report.price).lte(0) ||
    !crosses(order, report.price)
  )
    throw Error("Invalid fill price");
  // A final fill can win the race against cancellation. A partial fill keeps it pending.
  if (filled === order.size) return { status: "FILLED", filled };
  const status =
    order.status === "CANCEL_PENDING" ? "CANCEL_PENDING" : "PARTIALLY_FILLED";
  return { status, filled };
}
