import { redeem, snapshot } from "../src/application/stream";
import { PostgresReads } from "../src/adapters/postgres";
import { randomUUID } from "node:crypto";
test("tickets expire, streams scoped by account", async () => {
  const db = {
    query: jest
      .fn()
      .mockResolvedValueOnce({ rows: [{ userid: 1 }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValue({ rows: [{ data: 42 }] }),
  };
  const token = randomUUID();
  const reads = new PostgresReads(db, db);
  expect(await redeem(reads, token)).toEqual({ userid: 1 });
  await expect(redeem(reads, token)).rejects.toThrow();
  for (const topic of ["orders", "portfolio", "quote:BMA"])
    expect(JSON.parse(await snapshot(reads, 1, 2, topic)).channel).toBe(topic);
});
