import { Reads } from "../src/application/reads";
test("private views always read the writer", async () => {
  const db = () => ({
    query: jest.fn().mockResolvedValue({ rows: [{ data: 42 }] }),
  });
  const w = db(),
    r = db(),
    service = new Reads(w, r);
  expect(await service.portfolio(1, 1)).toBe(42);
  await service.search("banco");
  await service.quote("BMA");
  await service.orders(1, 1, 5);
  await service.order(1, 1, 3);
  await service.fills(1, 2);
  expect(w.query.mock.calls.map((c) => c[1])).toEqual([
    [1, 1],
    [1, 1, 5],
    [1, 1, 3],
    [1, 2],
  ]);
  expect(r.query).toHaveBeenCalledTimes(2);
});
