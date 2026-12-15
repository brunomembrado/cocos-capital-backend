export interface Database {
  query(
    sql: string,
    args?: unknown[],
  ): Promise<{ rows: Record<string, any>[] }>;
}
export class Reads {
  constructor(
    private writer: Database,
    private reader: Database,
  ) {}
  async portfolio(user: number, v: number) {
    return (
      await this.writer.query("select portfolio($1,$2) as data", [user, v])
    ).rows[0].data;
  }
  async search(q: string) {
    return (await this.reader.query("select * from search_assets($1)", [q]))
      .rows;
  }
  async quote(ticker: string) {
    return (
      await this.reader.query(
        "select ticker,close,previousclose,date,source,observed from quotes where ticker=$1 and type<>'MONEDA'",
        [ticker],
      )
    ).rows[0];
  }
  async orders(user: number, v: number, cursor: number) {
    return (
      await this.writer.query(
        "select * from orders where userid=$1 and version=$2 and id<$3 order by id desc limit 50",
        [user, v, cursor],
      )
    ).rows;
  }
  async order(user: number, v: number, id: number) {
    return (
      await this.writer.query(
        "select * from orders where userid=$1 and version=$2 and id=$3",
        [user, v, id],
      )
    ).rows[0];
  }
  async fills(user: number, id: number) {
    return (
      await this.writer.query(
        "select f.* from fills f join orders o on o.id=f.orderid where o.userid=$1 and o.version=2 and o.id=$2 order by created,f.id",
        [user, id],
      )
    ).rows;
  }
}
