import type { AccountQueries, MarketQueries, Tickets, Version } from "./ports";
import { z } from "zod";
export const channel = z
  .string()
  .regex(/^(portfolio|orders|quote:[A-Z0-9.-]{1,10})$/);
export async function redeem(tickets: Pick<Tickets, "consume">, token: string) {
  const user = await tickets.consume(z.uuid().parse(token));
  if (!user) throw Error("Expired ticket");
  return user;
}
export type StreamStore = Pick<AccountQueries, "orders" | "portfolio"> &
  Pick<MarketQueries, "quote">;
export async function snapshot(
  reads: StreamStore,
  user: number,
  v: Version,
  topic: string,
) {
  channel.parse(topic);
  const data =
    topic === "orders"
      ? await reads.orders(user, v, 2147483647)
      : topic === "portfolio"
        ? await reads.portfolio(user, v)
        : await reads.quote(topic.slice(6));
  return JSON.stringify({ version: v, channel: topic, data });
}
