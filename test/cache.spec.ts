import { database } from "./database";
const { db } = database("cache");
import { Cache, ingest } from "../src/adapters/cache";
test("cache coalesces misses and survives outages", async () => {
  const redis = {
    get: jest.fn().mockResolvedValueOnce("1").mockRejectedValue(Error()),
    set: jest.fn().mockRejectedValue(Error()),
  };
  const c = new Cache(redis),
    load = jest.fn().mockResolvedValue(2);
  expect(await c.read("q", 60, load)).toBe(1);
  expect(
    await Promise.all([c.read("q", 60, load), c.read("q", 60, load)]),
  ).toEqual([2, 2]);
  expect(load).toHaveBeenCalledTimes(1);
  await c.read("x", 60, async () => undefined);
  expect(redis.set).toHaveBeenCalledTimes(1);
});
test("updates invalidate quote cache", async () => {
  const c = { del: jest.fn() };
  await ingest(db, c, async () => Response.json([{ symbol: "PAMP", c: 1 }]));
  await ingest(db, c, async () => Response.json([]));
  expect(c.del).toHaveBeenCalledWith("quote:PAMP");
  await expect(ingest(db, c, async () => Response.error())).rejects.toThrow();
});
test("default feed rejects non price responses", async () => {
  const stub = jest.spyOn(global, "fetch").mockResolvedValue(Response.error());
  await expect(ingest(db, { del: jest.fn() })).rejects.toThrow();
  stub.mockRestore();
});
