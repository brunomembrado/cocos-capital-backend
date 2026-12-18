import { eq } from "drizzle-orm";
import { orders } from "./schema";
import { bookFill } from "./settlement";
import type { Session } from "./account";

// Bootstrap only. The migration already owns the transaction and advisory lock.
export async function importHistory(db: Session) {
  const deposits = await db
    .select()
    .from(orders)
    .where(eq(orders.side, "CASH_IN"));
  for (const { id, ...deposit } of deposits) {
    await db.insert(orders).values({ ...deposit, version: 2 });
  }
  const history = await db
    .select()
    .from(orders)
    .where(eq(orders.status, "FILLED"))
    .orderBy(orders.datetime, orders.id);
  for (const order of history) {
    await bookFill(
      db,
      order,
      {
        id: "seed-" + order.id,
        orderid: order.id,
        price: order.price,
        qty: order.size,
      },
      order.datetime,
    );
    await db
      .update(orders)
      .set({ filled: order.size })
      .where(eq(orders.id, order.id));
  }
}
