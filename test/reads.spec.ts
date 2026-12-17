import { Reads } from "../src/application/reads";
import { PostgresReads } from "../src/adapters/postgres";

test("private views always read the writer and only public market data uses the replica and cache", async () => {
  const db = () => ({
    query: jest.fn().mockResolvedValue({ rows: [{ data: 42 }] }),
  });
  const writer = db(),
    reader = db();
  const cache = { read: jest.fn((_key, _ttl, load) => load()) };
  const service = new Reads(new PostgresReads(writer, reader), cache);
  expect(await service.portfolio(1, 1)).toBe(42);
  await service.search(" Holcim (Argentina) S.A. ");
  await service.quote("bma");
  await service.orders(1, 1, 5);
  await service.order(1, 1, 3);
  await service.fills(1, 2, 2);
  await service.issueTicket(1, 1);
  expect(writer.query.mock.calls.map((c) => c[1])).toEqual([
    [1, 1],
    [1, 1, 5],
    [1, 1, 3],
    [1, 2],
    [1, 1],
  ]);
  expect(writer.query.mock.calls[0][0]).toContain("from users where id=$1");
  expect(reader.query.mock.calls.map((c) => c[1])).toEqual([
    ["holcim (argentina) s.a."],
    ["BMA"],
  ]);
  expect(cache.read.mock.calls.map(([key, ttl]) => [key, ttl])).toEqual([
    ["search:holcim (argentina) s.a.", 60],
    ["quote:BMA", 5],
  ]);
  for (const invalid of ["%", "_", " ", "A".repeat(65)])
    expect(() => service.search(invalid)).toThrow();
});
