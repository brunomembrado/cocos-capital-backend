import Decimal from "decimal.js";

// Monetary calculations never pass through binary floating point.
export const Amount = Decimal.clone({ precision: 48, toExpPos: 60 });
export type Amount = Decimal;
