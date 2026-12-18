import { z } from "zod";
import type { Report } from "../domain/execution";

const price = z
  .string()
  .regex(/^\d+(\.\d{1,2})?$/)
  .nullable();
export const venueRequest = z.object({
  key: z.string().uuid(),
  close: price,
  order: z.object({
    id: z.number().int().positive(),
    type: z.enum(["LIMIT", "MARKET"]),
    side: z.enum(["BUY", "SELL"]),
    status: z.enum(["PENDING", "NEW", "PARTIALLY_FILLED", "CANCEL_PENDING"]),
    price,
    size: z.number().int().positive(),
    filled: z.number().int().nonnegative(),
  }),
});
export type VenueRequest = z.infer<typeof venueRequest>;
export interface Venue {
  execute(request: VenueRequest): Promise<Report | null>;
}
