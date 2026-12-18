import { withReservations, availableFunds } from "../../domain/reservations";
import { and, eq, inArray, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { CommandError, type Version } from "../../application/ports";
import { openStates } from "../../domain/execution";
import { balances, instruments, orders, users, quotes } from "./schema";

export type Session = NodePgDatabase;
export async function lockAccount(db: Session, user: number) {
  const [account] = await db
    .select()
    .from(users)
    .where(eq(users.id, user))
    .for("update");
  if (!account) throw new CommandError("not_found");
}

export async function cashAsset(db: Session) {
  const [cash] = await db
    .select({ id: instruments.id })
    .from(instruments)
    .where(eq(instruments.ticker, "ARS"));
  return cash.id;
}

export async function holdings(db: Session, user: number, version: Version) {
  const rows = await db
    .select({
      asset: balances.asset,
      qty: balances.qty,
      average: balances.average,
      ticker: quotes.ticker,
      close: quotes.close,
      previousclose: quotes.previousclose,
    })
    .from(balances)
    .innerJoin(quotes, eq(quotes.id, balances.asset))
    .where(and(eq(balances.userid, user), eq(balances.version, version)))
    .orderBy(quotes.ticker);
  const pending = await openOrders(db, user, version);
  return withReservations(rows, pending);
}

// Risk checks only need one asset. Avoid loading quotes for the whole portfolio
// while the account is locked.
export async function availableForTrade(
  db: Session,
  user: number,
  version: Version,
  asset: number | "ARS",
) {
  const assetId = asset === "ARS" ? await cashAsset(db) : asset;
  const [balance] = await db
    .select({ qty: balances.qty })
    .from(balances)
    .where(
      and(
        eq(balances.userid, user),
        eq(balances.version, version),
        eq(balances.asset, assetId),
      ),
    );
  if (!balance) return "0";
  const relevant =
    asset === "ARS"
      ? eq(orders.side, "BUY")
      : and(eq(orders.side, "SELL"), eq(orders.instrumentid, asset));
  const pending = await openOrders(db, user, version, relevant);
  return availableFunds(asset, balance.qty, pending);
}

function openOrders(db: Session, user: number, version: Version, filter?: SQL) {
  return db
    .select({
      side: orders.side,
      price: orders.price,
      size: orders.size,
      filled: orders.filled,
      instrumentid: orders.instrumentid,
    })
    .from(orders)
    .where(
      and(
        eq(orders.userid, user),
        eq(orders.version, version),
        inArray(orders.status, openStates),
        filter,
      ),
    );
}
