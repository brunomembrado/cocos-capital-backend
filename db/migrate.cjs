const { Client } = require("pg"),
  fs = require("node:fs");
(async () => {
  const db = new Client();
  await db.connect();
  try {
    await db.query(
      "begin;select pg_advisory_xact_lock(53669);create table if not exists migrations(file text primary key)",
    );
    for (const file of fs
      .readdirSync("db")
      .filter((f) => f.endsWith(".sql"))
      .sort()) {
      if (
        (
          await db.query(
            "insert into migrations values($1) on conflict do nothing returning file",
            [file],
          )
        ).rowCount
      ) {
        const sql = fs.readFileSync("db/" + file, "utf8");
        await db.query(
          file === "00.sql" && process.env.SEED !== "demo"
            ? sql.split("INSERT INTO users")[0] +
                sql.slice(
                  sql.indexOf("INSERT INTO instruments"),
                  sql.indexOf('INSERT INTO "marketdata"'),
                )
            : sql,
        );
      }
    }
    if (process.env.APP_PASSWORD) {
      const { rows } = await db.query(
        "select format('CREATE ROLE runtime LOGIN PASSWORD %L', $1::text) ddl where not exists(select from pg_roles where rolname='runtime')",
        [process.env.APP_PASSWORD],
      );
      if (rows.length) await db.query(rows[0].ddl);
      await db.query(`GRANT USAGE ON SCHEMA public TO runtime;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO runtime;
GRANT INSERT,UPDATE ON orders,balances,outbox,reports TO runtime;
GRANT INSERT ON ledger,fills,requests,marketdata TO runtime;
GRANT INSERT,UPDATE,DELETE ON tickets,sockets TO runtime;
GRANT UPDATE ON users TO runtime;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO runtime`);
    }
    await db.query("commit");
  } finally {
    await db.end();
  }
})();
