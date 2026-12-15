import { Reads, Database } from "./reads";
import { z } from "zod";
export const channel = z
  .string()
  .regex(/^(portfolio|orders|quote:[A-Z0-9.-]{1,10})$/);
export async function redeem(db: Database, token: string) {
  const user = (
    await db.query(
      "delete from tickets where token=$1 and expires>now() returning userid,version",
      [z.uuid().parse(token)],
    )
  ).rows[0];
  if (!user) throw Error("Expired ticket");
  return user;
}
export async function snapshot(
  reads: Reads,
  user: number,
  v: number,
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
