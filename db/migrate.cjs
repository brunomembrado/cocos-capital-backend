const { Client } = require("pg");
const { importHistory } = require("../dist/adapters/postgres/import-history");
const { migrateDatabase } = require("./migrations/runner.cjs");

async function migrate() {
  if (process.env.PGHOST?.endsWith(".neon.tech"))
    throw Error("Never migrate the challenge origin");
  const db = new Client();
  await db.connect();
  try {
    await migrateDatabase(db, {
      seed: process.env.SEED,
      importHistory,
      configureRoles: (tx) => require("./roles.cjs")(tx, process.env),
    });
  } finally {
    await db.end();
  }
}
migrate().catch((error) => {
  console.error("Migration failed", error.code ?? error.message);
  process.exitCode = 1;
});
