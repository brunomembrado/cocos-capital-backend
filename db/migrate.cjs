const { Client } = require("pg");
const { readFileSync } = require("node:fs");
const { drizzle } = require("drizzle-orm/node-postgres");
const { importHistory } = require("../dist/adapters/postgres/import-history");
const read = (file) => readFileSync("db/" + file, "utf8");

async function initialize(db) {
  const source = read("00.sql");
  if (process.env.SEED === "neon") await require("./source.cjs")(db, source);
  else if (process.env.SEED === "demo") await db.query(source);
  else {
    // AWS receives the empty account schema and the public instrument catalog.
    const schema = source.split("INSERT INTO users")[0];
    const instruments = source.slice(
      source.indexOf("INSERT INTO instruments"),
      source.indexOf('INSERT INTO "marketdata"'),
    );
    await db.query(schema + instruments);
  }
  for (const name of ["catalog", "accounting", "subscriptions"])
    await db.query(read("schema/" + name + ".sql"));
  await importHistory(drizzle(db));
}

async function migrate() {
  if (process.env.PGHOST?.endsWith(".neon.tech"))
    throw Error("Never migrate the challenge origin");
  const db = new Client();
  await db.connect();
  try {
    await db.query("begin");
    await db.query("select pg_advisory_xact_lock(53669)");
    await db.query(
      "create table if not exists migrations(file text primary key)",
    );
    const { rows } = await db.query("select file from migrations");
    const applied = new Set(rows.map((row) => row.file));
    if (!applied.has("typescript-v1")) {
      if (applied.has("08.sql")) await db.query(read("upgrade.sql"));
      else if (applied.size === 0) await initialize(db);
      else throw Error("Incomplete legacy migration");
      await db.query(read("schema/integrity.sql"));
      await db.query("insert into migrations values('typescript-v1')");
    }
    if (!applied.has("venue-v1")) {
      await db.query(read("schema/venue.sql"));
      await db.query("insert into migrations values('venue-v1')");
    }
    await require("./roles.cjs")(db, process.env);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    await db.end();
  }
}
migrate().catch((error) => {
  console.error("Migration failed", error.code ?? error.name);
  process.exitCode = 1;
});
