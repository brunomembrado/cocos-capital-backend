import { CommandError } from "../application/ports";
import type {
  Access,
  AccountQueries,
  Asset,
  Command,
  CommandStore,
  Fill,
  MarketQueries,
  OrderRow,
  Portfolio,
  Quote,
  Receipt,
  Session,
  Ticket,
  Tickets,
  Version,
} from "../application/ports";

export interface Database {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    args?: unknown[],
  ): Promise<{ rows: Row[] }>;
}

export class PostgresAccess implements Access {
  constructor(private db: Database) {}
  async userForSubject(subject: string) {
    const { rows } = await this.db.query<{ userid: number }>(
      "select userid from identities where subject=$1",
      [subject],
    );
    return rows[0]?.userid;
  }
  async check() {
    await this.db.query("select 1");
  }
}

const orderColumns =
  "id,instrumentid,userid,size,price,type,side,status,datetime,filled,version,reason,updated";
export class PostgresReads implements AccountQueries, MarketQueries, Tickets {
  constructor(
    private writer: Database,
    private reader: Database,
  ) {}
  async portfolio(user: number, version: Version) {
    // portfolio() aggregates to zero even for a nonexistent account.
    const { rows } = await this.writer.query<{ data: Portfolio }>(
      "select portfolio(id,$2) as data from users where id=$1",
      [user, version],
    );
    return rows[0]?.data;
  }
  async search(term: string) {
    return (
      await this.reader.query<Asset>("select * from search_assets($1)", [term])
    ).rows;
  }
  async quote(ticker: string) {
    return (
      await this.reader.query<Quote>(
        "select ticker,close,previousclose,date,source,observed from quotes where ticker=$1 and type<>'MONEDA'",
        [ticker],
      )
    ).rows[0];
  }
  async orders(user: number, version: Version, cursor: number) {
    return (
      await this.writer.query<OrderRow>(
        `select ${orderColumns} from orders where userid=$1 and version=$2 and id<$3 order by id desc limit 50`,
        [user, version, cursor],
      )
    ).rows;
  }
  async order(user: number, version: Version, id: number) {
    return (
      await this.writer.query<OrderRow>(
        `select ${orderColumns} from orders where userid=$1 and version=$2 and id=$3`,
        [user, version, id],
      )
    ).rows[0];
  }
  async fills(user: number, id: number) {
    return (
      await this.writer.query<Fill>(
        "select f.id,f.orderid,f.qty,f.price,f.created from fills f join orders o on o.id=f.orderid where o.userid=$1 and o.version=2 and o.id=$2 order by f.created,f.id",
        [user, id],
      )
    ).rows;
  }
  async issue(user: number, version: Version) {
    return (
      await this.writer.query<Ticket>(
        "insert into tickets(userid,version) select id,$2 from users where id=$1 returning token,expires",
        [user, version],
      )
    ).rows[0];
  }
  async consume(token: string) {
    return (
      await this.writer.query<Session>(
        "delete from tickets where token=$1 and expires>now() returning userid,version",
        [token],
      )
    ).rows[0];
  }
}

const reasons = {
  P0404: "not_found",
  P0409: "conflict",
  P0422: "invalid_order",
  P0503: "unavailable",
} as const;

export class PostgresTrading implements CommandStore {
  constructor(private writer: Database) {}
  async execute({ user, version, key, order, cancelId, context }: Command) {
    try {
      const { rows } = await this.writer.query<{ data: Receipt }>(
        "select submit_command($1,$2,$3,$4,$5,$6,$7) as data",
        [
          user,
          version,
          key,
          order,
          cancelId,
          context.requestId,
          context.traceId,
        ],
      );
      return rows[0].data;
    } catch (error) {
      // Translate recognized business failures only. Never echo arbitrary DB text.
      if (
        error instanceof Error &&
        "code" in error &&
        typeof error.code === "string" &&
        Object.hasOwn(reasons, error.code)
      ) {
        throw new CommandError(reasons[error.code as keyof typeof reasons]);
      }
      throw error;
    }
  }
}

export async function audit(db: Database) {
  const { rows } = await db.query<{ audit: string }>("select audit()");
  return Number(rows[0].audit);
}
