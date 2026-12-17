const { Client } = require("pg"),
  fs = require("node:fs");
(async () => {
  if (process.env.PGHOST?.endsWith(".neon.tech"))
    throw Error("Never migrate the challenge origin");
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
        if (file === "00.sql" && process.env.SEED === "neon") {
          await require("./source.cjs")(db, sql);
          continue;
        }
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
    await require("./roles.cjs")(db, process.env);
    await db.query("commit");
  } finally {
    await db.end();
  }
})().catch((err) => {
  console.error("Migration failed", err.code ?? err.name);
  process.exitCode = 1;
});
