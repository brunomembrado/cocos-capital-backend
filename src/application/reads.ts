import { z } from "zod";
import { id, ticker } from "../domain/order";
import type {
  AccountQueries,
  MarketQueries,
  ReadCache,
  Tickets,
  Version,
} from "./ports";

// Match names such as "Holcim (Argentina) S.A." while rejecting LIKE wildcards.
const searchTerm = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[\p{L}\p{N} .&()'-]+$/u)
  .toLowerCase();

export class Reads {
  constructor(
    private store: AccountQueries & MarketQueries & Pick<Tickets, "issue">,
    private cache: ReadCache,
  ) {}
  portfolio(user: number, version: Version) {
    return this.store.portfolio(user, version);
  }
  search(query: unknown) {
    const term = searchTerm.parse(query);
    return this.cache.read("search:" + term, 60, () => this.store.search(term));
  }
  quote(value: unknown) {
    const symbol = ticker.parse(value);
    return this.cache.read("quote:" + symbol, 5, () =>
      this.store.quote(symbol),
    );
  }
  orders(user: number, version: Version, cursor: unknown) {
    return this.store.orders(
      user,
      version,
      id.default(2147483647).parse(cursor),
    );
  }
  order(user: number, version: Version, orderId: unknown) {
    return this.store.order(user, version, id.parse(orderId));
  }
  async fills(user: number, version: Version, orderId: unknown) {
    if (version === 2) return this.store.fills(user, id.parse(orderId));
  }
  issueTicket(user: number, version: Version) {
    return this.store.issue(user, version);
  }
}
