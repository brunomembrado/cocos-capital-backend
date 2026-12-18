jest.mock("../src/adapters/postgres", () => ({
  ...jest.requireActual("../src/adapters/postgres"),
  audit: jest.fn().mockResolvedValueOnce(3).mockResolvedValue(0),
}));
const mockQuery = jest.fn().mockResolvedValue({ rows: [{ audit: 0 }] });
const mockListen = jest.fn();
const mockClient = { connect: jest.fn(), query: mockQuery, on: jest.fn() };
jest.mock("pg", () => ({
  Pool: jest.fn(() => ({ query: mockQuery })),
  Client: jest.fn(() => mockClient),
}));
jest.mock("ioredis", () => ({ Redis: jest.fn(), Cluster: jest.fn() }));
jest.mock("@nestjs/core", () => ({
  NestFactory: {
    create: jest.fn(async () => ({
      listen: mockListen,
      getHttpServer: jest.fn(),
    })),
  },
}));
jest.mock("@nestjs/platform-fastify", () => ({
  FastifyAdapter: jest.fn(() => ({
    getInstance: () => ({ addHook: jest.fn() }),
  })),
}));
jest.mock("./../src/adapters/worker", () => ({
  relay: jest.fn(),
  runStep: jest.fn(),
  interval: jest.fn(),
}));
jest.mock("./../src/adapters/cache", () => ({
  Cache: jest.fn(),
  ingest: jest.fn(),
}));
jest.mock("./../src/adapters/auth", () => ({ identity: jest.fn() }));
jest.mock("./../src/adapters/stream", () => ({ localStream: jest.fn() }));
jest.mock("ws", () => ({ WebSocketServer: jest.fn() }));
jest.mock("jose", () => ({
  createRemoteJWKSet: jest.fn(),
  jwtVerify: jest.fn(async () => ({ payload: { sub: "ok" } })),
}));
jest.mock("node:http", () => ({
  ...jest.requireActual("node:http"),
  createServer: jest.fn(() => ({ listen: mockListen })),
}));
test("compose independent services", async () => {
  const { main } = require("../src/main");
  const { identity } = require("../src/adapters/auth");
  const { interval, relay, runStep } = require("../src/adapters/worker");
  await main({ ROLE: "read", MODE: "local" });
  mockClient.on.mock.calls[0][1]({ payload: "1:1" });
  await expect(identity.mock.calls.at(-1)[2]("bad")).rejects.toThrow();
  await main({ ROLE: "trading", API_PORT: "3302", API_BIND: "127.0.0.1" });
  await main({
    ROLE: "read",
    ISSUER: "https://issuer",
    READER_HOST: "replica",
    CACHE_TLS: "1",
  });
  expect(await identity.mock.calls.at(-1)[2]("jwt")).toEqual({ sub: "ok" });
  for (const env of [
    { ROLE: "execution", WS_ENDPOINT: "https://example.com", QUEUE: "fifo" },
    { ROLE: "execution" },
    { ROLE: "simulator" },
    { ROLE: "simulator", VENUE_URL: "http://venue/execute" },
    { ROLE: "venue" },
    { ROLE: "venue", VENUE_BIND: "127.0.0.1" },
    { ROLE: "market" },
  ])
    await main(env);
  const logs = jest.spyOn(console, "log").mockImplementation(() => {});
  mockQuery.mockResolvedValueOnce({ rows: [{ audit: "3" }] });
  for (const [run] of interval.mock.calls) await run();
  expect(runStep).toHaveBeenCalledWith(
    expect.anything(),
    "simulate",
    null,
    expect.anything(),
  );
  expect(runStep).toHaveBeenCalledWith(expect.anything(), "reconcile");
  expect(logs.mock.calls.map(([entry]) => JSON.parse(entry))).toEqual([
    expect.objectContaining({
      event: "ledger.audit",
      level: "error",
      audit: 3,
    }),
    expect.objectContaining({ event: "ledger.audit", level: "info", audit: 0 }),
  ]);
  logs.mockRestore();
  expect(relay).toHaveBeenCalledTimes(1);
  expect(mockListen).toHaveBeenCalledWith(3302, "127.0.0.1");
  expect(mockListen).toHaveBeenCalledWith(3000, "0.0.0.0");
});
jest.mock("../src/adapters/socket", () => ({ broadcast: jest.fn() }));
