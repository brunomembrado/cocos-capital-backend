import { Amount } from "./amount";
import type { Balance } from "./execution";

export function transfers(
  side: string,
  asset: number,
  cash: number,
  quantity: number,
  price: string,
) {
  const debit = side === "BUY" || side === "CASH_OUT";
  const payment = new Amount(price).mul(quantity);
  const entries = [{ asset: cash, delta: debit ? payment.negated() : payment }];
  if (asset !== cash)
    entries.push({ asset, delta: new Amount(debit ? quantity : -quantity) });
  return entries;
}

// A sale reduces quantity without changing the cost of the remaining units.
export function post(
  balance: Balance | undefined,
  delta: Amount,
  price: string,
): Balance {
  const previous = new Amount(balance?.qty ?? 0);
  const quantity = previous.plus(delta);
  let average = balance?.average ?? price;
  if (delta.isPositive()) {
    average = previous.lte(0)
      ? price
      : previous.mul(average).plus(delta.mul(price)).div(quantity).toFixed(20);
  }
  return { qty: quantity.toString(), average };
}
