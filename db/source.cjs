// The challenge origin is a read-only input. Only the local Compose postgres
// receives the migration connection and owns the new tables.
const { Client } = require("pg");
const { readFileSync } = require("node:fs");
const tables = {
  users: "id,email,accountnumber",
  instruments: "id,ticker,name,type",
  marketdata: "id,instrumentid,high,low,open,close,previousclose,date",
  orders: "id,instrumentid,userid,size,price,type,side,status,datetime",
};

async function snapshot() {
  const url = new URL(readFileSync(0, "utf8").trim());
  if (url.protocol !== "postgresql:" || !url.hostname.endsWith(".neon.tech")) {
    throw Error("Expected a Neon PostgreSQL origin");
  }
  // Do not accept arbitrary connection-string options (including TLS overrides).
  const source = new Client({
    host: url.hostname,
    port: 5432,
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    ssl: { rejectUnauthorized: true },
    enableChannelBinding: true,
    connectionTimeoutMillis: 10000,
  });
  const rows = {};
  try {
    await source.connect();
    await source.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await source.query("SET LOCAL statement_timeout = '10s'");
    for (const [table, columns] of Object.entries(tables)) {
      // Keep decimal amounts and dates as PostgreSQL JSON, never JS floats.
      const result = await source.query(
        `select jsonb_agg(t order by id)::text data from (select ${columns} from public.${table}) t`,
      );
      rows[table] = result.rows[0].data ?? "[]";
    }
    await source.query("ROLLBACK");
    return rows;
  } finally {
    await source.end();
  }
}

module.exports = async function seedSource(local, sql) {
  if (
    process.env.MODE !== "local" ||
    process.env.PGHOST !== "db" ||
    process.env.AWS_EXECUTION_ENV
  )
    throw Error("Use an isolated local Compose project");
  const rows = await snapshot();
  // The initial migration runs exactly once in an empty database. Compare
  // all four tables, then replace the fixture within this local transaction.
  await local.query(sql);
  for (const table of Object.keys(tables)) {
    const check = await local.query(
      `select count(*) as fixture_count, jsonb_agg(t order by id)=$1::jsonb as matches from ${table} t`,
      [rows[table]],
    );
    console.log(JSON.stringify({ table, ...check.rows[0] }));
  }
  await local.query(
    "TRUNCATE orders,marketdata,instruments,users RESTART IDENTITY",
  );
  for (const table of Object.keys(tables)) {
    await local.query(
      `insert into ${table} select * from jsonb_populate_recordset(null::${table}, $1::jsonb)`,
      [rows[table]],
    );
    await local.query(
      `select setval(pg_get_serial_sequence('${table}','id'),coalesce(max(id),1),count(*)>0) from ${table}`,
    );
  }
};
