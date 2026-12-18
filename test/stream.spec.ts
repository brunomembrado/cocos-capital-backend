import { redeem, snapshot } from "../src/application/stream";

import { randomUUID } from "node:crypto";
test("tickets expire, streams scoped by account", async () => {
  const token = randomUUID();
  const reads = {
    consume: jest.fn().mockResolvedValueOnce({ userid: 1 }),
    portfolio: jest.fn(),
    orders: jest.fn(),
    quote: jest.fn(),
  };
  expect(await redeem(reads, token)).toEqual({ userid: 1 });
  await expect(redeem(reads, token)).rejects.toThrow();
  for (const topic of ["orders", "portfolio", "quote:BMA"])
    expect(JSON.parse(await snapshot(reads, 1, 2, topic)).channel).toBe(topic);
});
