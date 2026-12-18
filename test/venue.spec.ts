import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { httpVenue, venueServer } from "../src/adapters/venue";
import type { VenueRequest } from "../src/application/venue";

test("venue returns the same result on retry and validates its HTTP contract", async () => {
  const server = venueServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const url = base + "/execute";
  const request: VenueRequest = {
    key: randomUUID(),
    close: "90",
    order: {
      id: 1,
      status: "PENDING",
      side: "BUY",
      type: "LIMIT",
      size: 4,
      filled: 0,
      price: "100",
    },
  };
  try {
    const venue = httpVenue(url);
    const expected = { id: request.key, orderid: 1, qty: 2, price: "90" };
    await expect(venue.execute(request)).resolves.toEqual(expected);
    await expect(venue.execute(request)).resolves.toEqual(expected);
    await expect(
      venue.execute({ ...request, close: null }),
    ).resolves.toBeNull();
    expect((await fetch(url)).status).toBe(404);
    expect(
      (await fetch(url, { method: "POST", body: "x".repeat(4097) })).status,
    ).toBe(400);
    expect(
      (await fetch(url, { method: "POST", body: JSON.stringify(request) }))
        .status,
    ).toBe(400);
    await expect(httpVenue(base + "/unknown").execute(request)).rejects.toThrow(
      "Venue unavailable",
    );

    const reply = { key: request.key, report: expected };
    const mock = jest.spyOn(global, "fetch");
    try {
      for (const result of [
        { ...reply, key: "wrong" },
        { ...reply, report: { ...expected, id: "wrong" } },
        { ...reply, report: { ...expected, orderid: 2 } },
      ]) {
        mock.mockResolvedValueOnce(Response.json(result));
        await expect(venue.execute(request)).rejects.toThrow("unrelated");
      }
    } finally {
      mock.mockRestore();
    }
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
