import { Reads } from "../src/application/reads";

test("private views always read the writer and only public market data uses the replica and cache", async () => {
  const store = {
    portfolio: jest.fn().mockResolvedValue(42),
    quote: jest.fn(),
    search: jest.fn(),
    order: jest.fn(),
    orders: jest.fn(),
    fills: jest.fn(),
    issue: jest.fn(),
  };
  const cache = { read: jest.fn((_key, _ttl, load) => load()) };
  const service = new Reads(store, cache);
  expect(await service.portfolio(1, 1)).toBe(42);
  await service.search(" Holcim (Argentina) S.A. ");
  await service.quote("bma");
  await service.orders(1, 1, 5);
  await service.order(1, 1, 3);
  await service.fills(1, 2, 2);
  await service.issueTicket(1, 1);
  expect(store.orders).toHaveBeenCalledWith(1, 1, 5);
  expect(store.order).toHaveBeenCalledWith(1, 1, 3);
  expect(store.search).toHaveBeenCalledWith("holcim (argentina) s.a.");
  expect(store.quote).toHaveBeenCalledWith("BMA");
  expect(cache.read.mock.calls.map(([key, ttl]) => [key, ttl])).toEqual([
    ["search:holcim (argentina) s.a.", 60],
    ["quote:BMA", 5],
  ]);
  for (const invalid of ["%", "_", " ", "A".repeat(65)])
    expect(() => service.search(invalid)).toThrow();
});
