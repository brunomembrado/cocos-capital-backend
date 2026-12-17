import { z } from "zod";
const money = z
  .union([z.string(), z.number()])
  .transform(String)
  .pipe(
    z
      .string()
      .regex(/^\d{1,14}(\.\d{1,2})?$/)
      .refine((s) => Number(s) > 0),
  );
export const ticker = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9.-]{1,10}$/);
export const id = z.coerce.number().int().positive().max(2147483647);
export const order = z
  .strictObject({
    ticker,
    side: z.enum(["BUY", "SELL"]),
    type: z.enum(["MARKET", "LIMIT"]),
    price: money.optional(),
    size: z.number().int().positive().max(2147483647).optional(),
    amount: money.optional(),
  })
  .refine((b) => (b.size === undefined) !== (b.amount === undefined))
  .refine((b) => (b.type === "LIMIT") === (b.price !== undefined));

export type OrderInput = z.infer<typeof order>;
