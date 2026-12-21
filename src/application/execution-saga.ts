import type { Report } from "../domain/execution";
import type { RequestContext } from "./request-context";
import type { Venue, VenueRequest } from "./venue";

export type OrderEvent = Partial<RequestContext> & {
  id: number;
  userid: number;
  orderId: number;
  status: string;
  version: number;
};

export interface VenueCommands {
  claim(): Promise<VenueRequest | undefined>;
  record(
    request: VenueRequest,
    report: Report | null,
  ): Promise<OrderEvent | undefined>;
}

export async function dispatchNext(commands: VenueCommands, venue: Venue) {
  const request = await commands.claim();
  if (!request) return;

  // claim commits before HTTP. A timeout leaves the same command available for retry.
  const report = await venue.execute(request);

  // A null response means no match. Only the reconciler can book a reported fill.
  return commands.record(request, report);
}
