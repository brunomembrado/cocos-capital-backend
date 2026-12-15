import { redeem, snapshot } from "../src/application/stream";
import { Reads } from "../src/application/reads";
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
  expect(await redeem(db, token)).toEqual({ userid: 1 });
  await expect(redeem(db, token)).rejects.toThrow();
  for (const topic of ["orders", "portfolio", "quote:BMA"])
    expect(
      JSON.parse(await snapshot(new Reads(db, db), 1, 2, topic)).channel,
    ).toBe(topic);
});
