import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { importHistory } from "../src/adapters/postgres/import-history";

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
    for (const file of [
      "00",
      "schema/catalog",
      "schema/accounting",
      "schema/subscriptions",
      "schema/integrity",
      "schema/venue",
    ]) {
      await pool.query(readFileSync("db/" + file + ".sql", "utf8"));
    }
    await db.transaction(importHistory);
  });
  afterAll(() => pool.end());
  return { db, pool };
}
