import type { OrderInput } from "../domain/order";
import type { RequestContext } from "./request-context";

export type Version = 1 | 2;
type Portfolio = {
  cash: string;
  available: string;
  reserved: string;
  total: string | null;
  positions: {
    ticker: string;
    quantity: number;
    available: number;
    reserved: number;
    anomaly: boolean;
    value: string | null;
    returnPct: number | null;
    dailyPct: number | null;
  }[];
};
type Asset = { id: number; ticker: string; name: string };
type Quote = {
  ticker: string;
  close: string | null;
  previousclose: string | null;
  date: Date | string | null;
  source: string | null;
  observed: Date | string | null;
};
type OrderFields = {
  id: number;
  instrumentid: number;
  userid: number;
  size: number;
  filled: number;
  type: string;
  side: string;
  status: string;
  version: Version;
  reason: string | null;
};
// Preserve decimals as strings. Command receipts carry JSON timestamps.
type OrderRow = OrderFields & {
  price: string | null;
  datetime: Date;
  updated: Date;
};
type Receipt = OrderFields & {
  price: string | null;
  datetime: string;
  updated: string;
};
type Fill = {
  id: string;
  orderid: number;
  qty: number;
  price: string;
  created: Date;
};
type Ticket = { token: string; expires: Date };
type Session = { userid: number; version: Version };

export interface AccountQueries {
  portfolio(user: number, version: Version): Promise<Portfolio | undefined>;
  orders(user: number, version: Version, cursor: number): Promise<OrderRow[]>;
  order(
    user: number,
    version: Version,
    id: number,
  ): Promise<OrderRow | undefined>;
  fills(user: number, id: number): Promise<Fill[]>;
}
export interface MarketQueries {
  search(term: string): Promise<Asset[]>;
  quote(ticker: string): Promise<Quote | undefined>;
}
export interface Tickets {
  issue(user: number, version: Version): Promise<Ticket | undefined>;
  consume(token: string): Promise<Session | undefined>;
}
export interface ReadCache {
  read<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T>;
}
export interface Access {
  userForSubject(subject: string): Promise<number | undefined>;
  check(): Promise<void>;
}
export type Command = {
  user: number;
  version: Version;
  key: string;
  context: RequestContext;
} & ({ order: OrderInput; cancelId: null } | { order: null; cancelId: number });

export interface CommandStore {
  execute(command: Command): Promise<Receipt>;
}

export class CommandError extends Error {
  constructor(
    public readonly reason:
      "not_found" | "conflict" | "invalid_order" | "unavailable",
  ) {
    super(reason);
  }
}

export type {
  Portfolio,
  Asset,
  Quote,
  OrderRow,
  Receipt,
  Fill,
  Ticket,
  Session,
};
