const { createHash } = require("node:crypto");
const { readdirSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { drizzle } = require("drizzle-orm/node-postgres");

const baseline = "0001_trading_baseline";
const aliases = new Map([
  [baseline, "typescript-v1"],
  ["0002_venue_saga", "venue-v1"],
]);

function versions() {
  const folders = readdirSync(__dirname, { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && /^\d{4}_[a-z0-9_]+$/.test(entry.name),
    )
    .map((entry) => entry.name)
    .sort();
  if (
    new Set(folders.map((name) => name.slice(0, 4))).size !== folders.length
  ) {
    throw Error("Duplicate migration version");
  }
  return folders.map((name) => {
    const folder = join(__dirname, name);
    const files = new Map(
      readdirSync(folder)
        .filter((file) => file.endsWith(".sql"))
        .sort()
        .map((file) => [file, readFileSync(join(folder, file), "utf8")]),
    );
    const checksum = createHash("sha256")
      .update(JSON.stringify([...files]))
      .digest("hex");
    return { name, files, checksum };
  });
}

async function initialize(db, files, { seed, importHistory }) {
  const source = readFileSync(join(__dirname, "..", "00.sql"), "utf8");
  if (seed === "neon") await require("../source.cjs")(db, source);
  else if (seed === "demo") await db.query(source);
  else {
    // AWS receives the empty account schema and the public instrument catalog.
    const schema = source.split("INSERT INTO users")[0];
    const instruments = source.slice(
      source.indexOf("INSERT INTO instruments"),
      source.indexOf('INSERT INTO "marketdata"'),
    );
    await db.query(schema + instruments);
  }
  for (const file of [
    "01_catalog.sql",
    "02_accounting.sql",
    "03_subscriptions.sql",
  ]) {
    await db.query(files.get(file));
  }
  await importHistory(drizzle(db));
}

// The caller holds the migration lock for schema, history and role grants.
async function applyMigrations(db, options) {
  await db.query(`create table if not exists migrations(file text primary key);
    alter table migrations add column if not exists checksum text;
    alter table migrations add column if not exists applied_at timestamptz;`);
  const { rows } = await db.query("select file, checksum from migrations");
  const applied = new Map(rows.map((row) => [row.file, row.checksum]));

  for (const { name, files, checksum } of versions()) {
    if (applied.has(name)) {
      if (applied.get(name) !== checksum)
        throw Error("Checksum mismatch for " + name);
      continue;
    }
    const alias = aliases.get(name);
    if (!applied.has(alias)) {
      if (name === baseline) {
        if (applied.has("08.sql"))
          await db.query(files.get("legacy-upgrade.sql"));
        else if (applied.size === 0) await initialize(db, files, options);
        else throw Error("Incomplete legacy migration");
        await db.query(files.get("04_integrity.sql"));
      } else {
        const sql = files.get("up.sql");
        if (!sql) throw Error("Missing up.sql for " + name);
        await db.query(sql);
      }
      if (alias)
        await db.query("insert into migrations(file) values($1)", [alias]);
    }
    await db.query(
      "insert into migrations(file, checksum, applied_at) values($1, $2, now())",
      [name, checksum],
    );
  }
}

async function migrateDatabase(db, options) {
  await db.query("begin");
  try {
    await db.query("select pg_advisory_xact_lock(53669)");
    await applyMigrations(db, options);
    await options.configureRoles?.(db);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

module.exports = { migrateDatabase };
