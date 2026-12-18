import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { importHistory } from "../src/adapters/postgres/import-history";

export async function migrate(pool: Pool) {
  const client = await pool.connect();
  try {
    const { migrateDatabase } = require("../db/migrations/runner.cjs");
    await migrateDatabase(client, { seed: "demo", importHistory });
  } finally {
    client.release();
  }
}

// Each suite owns a different database in the disposable test container.
export function database(name: string) {
  if (
    process.env.PGHOST !== "127.0.0.1" ||
    process.env.PGPASSWORD !== "ephemeral" ||
    !/^[a-z]+$/.test(name)
  )
    throw Error("Use pnpm test");
  const pool = new Pool({ database: name });
  const db = drizzle(pool);
  beforeAll(async () => {
    const admin = new Pool();
    try {
      await admin.query("create database " + name);
    } finally {
      await admin.end();
    }
    await migrate(pool);
  });
  afterAll(() => pool.end());
  return { db, pool };
}
