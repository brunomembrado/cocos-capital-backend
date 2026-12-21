import {
  applyReport,
  cancellationState,
  openStates,
} from "../src/domain/execution";
import { availableFunds } from "../src/domain/reservations";

const order = {
  id: 12,
  instrumentid: 7,
  type: "LIMIT",
  side: "BUY",
  status: "NEW",
  size: 4,
  filled: 0,
  price: "10",
};

test.each([
  [1, "NEW", "CANCELLED"],
  [1, "FILLED", null],
  [2, "PENDING", "CANCEL_PENDING"],
  [2, "NEW", "CANCEL_PENDING"],
  [2, "PARTIALLY_FILLED", "CANCEL_PENDING"],
  [2, "CANCEL_PENDING", null],
  [2, "IN_DOUBT", null],
  [2, "FILLED", null],
  [2, "CANCELLED", null],
] as const)("V%i · cancelar %s devuelve %s", (version, status, expected) => {
  expect(cancellationState(version, status)).toBe(expected);
});

// Compra de 4 a $10 con $100 iniciales. Ya se liquidaron 2 y quedan $80 en caja.
test.each([
  { qty: 0, status: "CANCELLED", filled: 2, available: "80" },
  { qty: 1, status: "CANCEL_PENDING", filled: 3, available: "60" },
  { qty: 2, status: "FILLED", filled: 4, available: "60" },
])(
  "V2 · durante la cancelación un reporte de $qty deja $status",
  ({ qty, status, filled, available }) => {
    const pending = { ...order, status: "CANCEL_PENDING", filled: 2 };
    const next = applyReport(pending, {
      id: "report",
      orderid: order.id,
      qty,
      price: order.price,
    });
    expect(next).toEqual({ status, filled });
    const holds = openStates.includes(next.status)
      ? [{ ...pending, ...next }]
      : [];
    const cash = String(80 - qty * 10);
    expect(availableFunds("ARS", cash, holds)).toBe(available);
  },
);
