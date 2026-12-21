import { eq } from "drizzle-orm";
import { database } from "../test/database";
import { Trading } from "../src/application/trading";
import { PlaceOrder } from "../src/application/place-order";
import { PostgresReads, audit } from "../src/adapters/postgres";
import { PostgresUnitOfWork } from "../src/adapters/postgres/unit-of-work";
import { executionStep } from "../src/adapters/postgres/jobs";
import {
  ledger,
  orders,
  outbox,
  reports,
  venueCommands,
} from "../src/adapters/postgres/schema";

const buy = { ticker: "PAMP", side: "BUY", type: "MARKET", size: 4 };

function fixture(name: string) {
  const { pool, db } = database(name);
  const trading = new Trading(new PlaceOrder(new PostgresUnitOfWork(db)));
  const reads = new PostgresReads(db, db);
  return { db, pool, trading, reads };
}

describe("V1 · idempotencia", () => {
  const { db, trading, reads } = fixture("receipts");
  test("dos altas simultáneas con la misma clave liquidan una sola compra", async () => {
    const send = () => trading.submit(1, 1, "same-key", buy);
    const [first, replay] = await Promise.all([send(), send()]);
    expect(first).toMatchObject({ status: "FILLED", filled: 4 });
    expect(replay).toEqual(first);
    await expect(
      trading.submit(1, 1, "same-key", { ...buy, size: 1 }),
    ).rejects.toMatchObject({ reason: "conflict" });
    expect(await reads.portfolio(1, 1)).toMatchObject({
      cash: "749296.60",
      reserved: "125500.00",
    });
    expect(await db.select().from(outbox)).toHaveLength(1);
    expect(await audit(db)).toBe(0);
  });
});

describe("V2 · ejecución externa", () => {
  const { db, pool, trading, reads } = fixture("dispatch");
  test("el comando ya es visible y otra conexión puede cancelar durante HTTP", async () => {
    await executionStep(db, "simulate", null);
    await executionStep(db, "reconcile", null);
    const order = await trading.submit(1, 2, "place", buy);
    await db
      .update(orders)
      .set({ updated: new Date(0) })
      .where(eq(orders.id, order.id));

    await executionStep(db, "simulate", null, {
      async execute(request) {
        const [command] = await db
          .select()
          .from(venueCommands)
          .where(eq(venueCommands.orderid, order.id));
        expect(command.request).toEqual(request);
        await pool.query(
          "select id from orders where id=$1 for update nowait",
          [order.id],
        );
        await pool.query("select id from users where id=1 for update nowait");
        const cancel = await trading.submit(
          1,
          2,
          "cancel",
          undefined,
          order.id,
        );
        expect(cancel.status).toBe("CANCEL_PENDING");
        return { id: request.key, orderid: order.id, qty: 2, price: "925.85" };
      },
    });
    await executionStep(db, "reconcile", order.id);
    expect(await reads.order(1, 2, order.id)).toMatchObject({
      status: "CANCEL_PENDING",
      filled: 2,
    });
    expect(await reads.portfolio(1, 2)).toMatchObject({ reserved: "1851.70" });
  });
});

describe("V2 · atomicidad de la conciliación", () => {
  const { db, pool, trading, reads } = fixture("settlement");
  test("si falla el outbox, el reporte queda pendiente y dos reintentos generan un solo fill", async () => {
    await executionStep(db, "simulate", null);
    await executionStep(db, "reconcile", null);
    const order = await trading.submit(1, 2, "place", buy);
    const before = await reads.portfolio(1, 2);
    const report = { id: "fill-1", orderid: order.id, qty: 2, price: "925.85" };
    await db.insert(reports).values(report);
    const reconcile = () => executionStep(db, "reconcile", order.id);
    const entries = () =>
      db.select().from(ledger).where(eq(ledger.fill, report.id));

    // El outbox se escribe al final, cuando ya se intentó asentar el fill.
    await pool.query(
      "alter table outbox add constraint fail_publish check (false) not valid",
    );
    try {
      await expect(reconcile()).rejects.toMatchObject({
        cause: { constraint: "fail_publish" },
      });
    } finally {
      await pool.query("alter table outbox drop constraint fail_publish");
    }
    expect(await reads.portfolio(1, 2)).toEqual(before);
    expect(await reads.order(1, 2, order.id)).toMatchObject({
      status: "PENDING",
      filled: 0,
    });
    expect(await reads.fills(1, order.id)).toHaveLength(0);
    expect(await entries()).toHaveLength(0);
    expect(await db.select().from(reports)).toMatchObject([{ applied: null }]);

    await Promise.all([reconcile(), reconcile()]);
    expect(await reads.order(1, 2, order.id)).toMatchObject({
      status: "PARTIALLY_FILLED",
      filled: 2,
    });
    expect(await reads.fills(1, order.id)).toMatchObject([
      { id: report.id, qty: 2 },
    ]);
    expect(await entries()).toHaveLength(2);
    expect(await db.select().from(outbox)).toHaveLength(2);
    expect(await audit(db)).toBe(0);
  });
});
