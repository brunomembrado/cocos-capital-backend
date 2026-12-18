import {
  pgTable,
  integer,
  numeric,
  text,
  timestamp,
  date,
  jsonb,
  uuid,
  serial,
  bigint,
  bigserial,
} from "drizzle-orm/pg-core";
import type { Receipt, Version } from "../../application/ports";
import type { RequestContext } from "../../application/request-context";

const key = () => serial("id").primaryKey();
const account = () => ({
  userid: integer().notNull(),
  version: integer().$type<Version>().notNull(),
});
const instant = () => timestamp({ withTimezone: true }).defaultNow().notNull();
export const users = pgTable("users", { id: key() });
export const identities = pgTable("identities", {
  subject: text().primaryKey(),
  userid: integer().notNull(),
});
const instrument = () => ({
  id: key(),
  ticker: text().notNull(),
  name: text().notNull(),
  type: text().notNull(),
  search: text().notNull(),
});
const quote = () => ({
  close: numeric(),
  previousclose: numeric(),
  date: date(),
  observed: timestamp({ withTimezone: true }),
  source: text(),
});
export const instruments = pgTable("instruments", instrument());
export const quotes = pgTable("quotes", { ...instrument(), ...quote() });
export const prices = pgTable("marketdata", {
  id: key(),
  instrumentid: integer().notNull(),
  ...quote(),
});
export const orders = pgTable("orders", {
  id: key(),
  ...account(),
  instrumentid: integer().notNull(),
  size: integer().notNull(),
  price: numeric(),
  type: text().notNull(),
  side: text().notNull(),
  status: text().notNull(),
  reason: text(),
  filled: integer().notNull().default(0),
  datetime: timestamp().notNull(),
  updated: instant(),
});
export const requests = pgTable("requests", {
  ...account(),
  key: text().notNull(),
  body: jsonb(),
  result: jsonb().$type<Receipt>().notNull(),
});
export const balances = pgTable("balances", {
  ...account(),
  asset: integer().notNull(),
  qty: numeric().notNull(),
  average: numeric().notNull(),
});
export const ledger = pgTable("ledger", {
  ...account(),
  asset: integer().notNull(),
  fill: text().notNull(),
  delta: numeric().notNull(),
});
const execution = () => ({
  id: text().primaryKey(),
  orderid: integer().notNull(),
  qty: integer().notNull(),
  created: instant(),
});
export const fills = pgTable("fills", {
  ...execution(),
  price: numeric().notNull(),
});
export const venueCommands = pgTable("venue_commands", {
  orderid: integer().primaryKey(),
  request: jsonb()
    .$type<import("../../application/venue").VenueRequest>()
    .notNull(),
  retryAt: timestamp("retry_at", { withTimezone: true }).defaultNow().notNull(),
});
export const reports = pgTable("reports", {
  ...execution(),
  price: numeric(),
  applied: timestamp({ withTimezone: true }),
});
export const health = pgTable("worker_health", {
  name: text().primaryKey(),
  seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
});
export const context = pgTable("order_context", {
  orderid: integer().primaryKey(),
  requestId: text("request_id").notNull(),
  traceId: text("trace_id").notNull(),
});
type Event = Partial<RequestContext> & {
  id: number;
  userid: number;
  orderId: number;
  status: string;
  version: number;
};
export const outbox = pgTable("outbox", {
  id: bigserial({ mode: "bigint" }).primaryKey(),
  orderid: integer(),
  event: jsonb().$type<Event>().notNull(),
  sent: timestamp({ withTimezone: true }),
  lease: timestamp("lease_until", { withTimezone: true }),
  attempts: integer().default(0).notNull(),
});
export const tickets = pgTable("tickets", {
  ...account(),
  token: uuid().defaultRandom().notNull(),
  expires: instant(),
});
export const sockets = pgTable("sockets", {
  ...account(),
  connection: text().primaryKey(),
  channel: text().notNull(),
  expires: instant(),
  revision: bigint({ mode: "bigint" }).default(1n),
  delivered: bigint({ mode: "bigint" }).default(0n),
});
export const discrepancies = pgTable("discrepancies", account());
