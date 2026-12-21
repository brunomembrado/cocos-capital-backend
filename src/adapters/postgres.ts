import { and, eq, lt, gt, ne, desc, sql } from "drizzle-orm";
import type {
  Access,
  AccountQueries,
  MarketQueries,
  Tickets,
  Version,
} from "../application/ports";
import { portfolio } from "../domain/portfolio";
import { holdings, type Session } from "./postgres/account";
import {
  users,
  identities,
  instruments,
  quotes,
  orders,
  fills,
  tickets,
} from "./postgres/schema";
export { audit } from "./postgres/jobs";
export type Database = Session;

export class PostgresAccess implements Access {
  constructor(private db: Session) {}
  async userForSubject(subject: string) {
    const [identity] = await this.db
      .select()
      .from(identities)
      .where(eq(identities.subject, subject));
    return identity?.userid;
  }
  async check() {
    await this.db.execute(sql`select 1`);
  }
}

export class PostgresReads implements AccountQueries, MarketQueries, Tickets {
  constructor(
    private writer: Session,
    private reader: Session,
  ) {}
  portfolio(user: number, version: Version) {
    // Balances and open orders must reflect the same point in time during a fill.
    return this.writer.transaction(
      async (tx) => {
        const [account] = await tx
          .select()
          .from(users)
          .where(eq(users.id, user));
        if (!account) return undefined;
        return portfolio(await holdings(tx, user, version));
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }
  async search(term: string) {
    const { id, ticker, name, type, search } = instruments;
    const normalized = sql`lower(unaccent(${term}))`;
    return this.reader
      .select({ id, ticker, name })
      .from(instruments)
      .where(
        and(
          ne(type, "MONEDA"),
          sql`(${search} like '%' || ${normalized} || '%' or ${search} %> ${normalized})`,
        ),
      )
      .orderBy(
        desc(sql`${ticker}=upper(${normalized})`),
        desc(sql`starts_with(${ticker},upper(${normalized}))`),
        desc(sql`word_similarity(${normalized},${search})`),
        ticker,
      )
      .limit(50);
  }
  async quote(symbol: string) {
    const { ticker, close, previousclose, date, source, observed, type } =
      quotes;
    const [quote] = await this.reader
      .select({ ticker, close, previousclose, date, source, observed })
      .from(quotes)
      .where(and(eq(ticker, symbol), ne(type, "MONEDA")));
    return quote;
  }
  private ownedBy(user: number, version: Version) {
    return and(eq(orders.userid, user), eq(orders.version, version));
  }
  async orders(user: number, version: Version, cursor: number) {
    return this.writer
      .select()
      .from(orders)
      .where(and(this.ownedBy(user, version), lt(orders.id, cursor)))
      .orderBy(desc(orders.id))
      .limit(50);
  }
  async order(user: number, version: Version, id: number) {
    const [order] = await this.writer
      .select()
      .from(orders)
      .where(and(this.ownedBy(user, version), eq(orders.id, id)));
    return order;
  }
  async fills(user: number, id: number) {
    const rows = await this.writer
      .select({ fill: fills })
      .from(fills)
      .innerJoin(orders, eq(orders.id, fills.orderid))
      .where(and(this.ownedBy(user, 2), eq(orders.id, id)))
      .orderBy(fills.created, fills.id);
    return rows.map((row) => row.fill);
  }
  async issue(user: number, version: Version) {
    const [account] = await this.writer
      .select()
      .from(users)
      .where(eq(users.id, user));
    if (!account) return undefined;
    const [ticket] = await this.writer
      .insert(tickets)
      .values({ userid: user, version })
      .returning({ token: tickets.token, expires: tickets.expires });
    return ticket;
  }
  async consume(token: string) {
    const [session] = await this.writer
      .delete(tickets)
      .where(and(eq(tickets.token, token), gt(tickets.expires, sql`now()`)))
      .returning({ userid: tickets.userid, version: tickets.version });
    return session;
  }
}
