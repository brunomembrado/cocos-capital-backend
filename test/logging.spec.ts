import fastify from "fastify";
import { trace, type Span } from "@opentelemetry/api";
import { randomUUID } from "node:crypto";
import {
  logEvent,
  requestContext,
  withRequestContext,
} from "../src/application/request-context";
import { SafeNestLogger, registerHttpLogs } from "../src/adapters/http-logs";

const traceId = "096c38809be05ae49cdacb38b49269ec";
const traceparent = "00-" + traceId + "-0123456789abcdef-01";
const server = fastify();
registerHttpLogs(server, "trading");
server.post("/api/:v/orders/:id", async () => {
  const first = requestContext();
  await new Promise<void>((resolve) => setImmediate(resolve));
  return { first, second: requestContext() };
});
server.get("/error", async () => {
  throw Error("internal secret");
});
const entries: Record<string, unknown>[] = [];
beforeEach(() => {
  entries.length = 0;
  jest.spyOn(console, "log").mockImplementation((line) => {
    entries.push(JSON.parse(line));
  });
});
afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  await server.close();
});
test("parallel requests preserve correlation through promises and emit only route templates", async () => {
  const headers = {
    "x-request-id": "abc-123_X",
    traceparent,
    authorization: "Bearer private",
    "idempotency-key": "private-key",
  };
  const results = await Promise.all(
    ["v1", "v2"].map((v) =>
      server.inject({
        method: "POST",
        url: "/api/" + v + "/orders/private-id?ticket=private",
        headers: { ...headers, "x-request-id": headers["x-request-id"] + v },
        payload: { sensitive: "private" },
      }),
    ),
  );
  for (const [index, result] of results.entries()) {
    const version = "v" + (index + 1);
    const context = { requestId: "abc-123_X" + version, traceId };
    expect(result.statusCode).toBe(200);
    expect(result.headers["x-request-id"]).toBe(context.requestId);
    expect(result.headers["x-trace-id"]).toBe(traceId);
    expect(result.json()).toEqual({ first: context, second: context });
    expect(entries).toContainEqual(
      expect.objectContaining({
        ...context,
        level: "info",
        service: "trading",
        version,
        method: "POST",
        event: "http.request",
        route: "/api/:v/orders/:id",
        status: 200,
        durationMs: expect.any(Number),
      }),
    );
  }
  expect(entries).toHaveLength(2);
  expect(JSON.stringify(entries)).not.toMatch(
    /private|ticket|sensitive|Bearer/,
  );
});
test("bad headers and unknown routes get clean IDs without logging route values", async () => {
  for (const parent of [
    "not-w3c",
    "00-" + "0".repeat(32) + "-0123456789abcdef-01",
    "00-" + traceId + "-0000000000000000-00",
  ]) {
    const result = await server.inject({
      url: "/unknown/secret?query=secret",
      headers: { "x-request-id": "secret with spaces", traceparent: parent },
    });
    expect(result.statusCode).toBe(404);
    expect(result.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.headers["x-trace-id"]).toMatch(/^[0-9a-f]{32}$/);
    expect(result.headers["x-trace-id"]).not.toBe(traceId);
    expect(entries.at(-1)).toMatchObject({ level: "warn", status: 404 });
  }
  expect(JSON.stringify(entries)).not.toContain("secret");
});
test("errors redact details even outside controller execution", async () => {
  const result = await server.inject("/error");
  expect(entries.at(-1)).toMatchObject({
    level: "error",
    status: 500,
    requestId: result.headers["x-request-id"],
  });
  const invalid = await server.inject({
    method: "POST",
    url: "/api/v1/orders/1",
    headers: { "content-type": "application/json" },
    payload: "{secret",
  });
  expect(entries.at(-1)).toMatchObject({
    level: "warn",
    status: 400,
    traceId: invalid.headers["x-trace-id"],
  });
  const logger: Pick<import("@nestjs/common").LoggerService, "error"> =
    new SafeNestLogger();
  logger.error(Error("secret"));
  expect(entries.at(-1)).toMatchObject({ level: "error", event: "nest.error" });
  expect(JSON.stringify(entries)).not.toContain("secret");
});
test("OTel span ID takes precedence over user-supplied traceparent", async () => {
  const span = { spanContext: () => ({ traceId }), setAttributes: jest.fn() };
  jest.spyOn(trace, "getActiveSpan").mockReturnValue(span as unknown as Span);
  const result = await server.inject({
    method: "POST",
    url: "/api/v1/orders/2",
    headers: { traceparent: traceparent.replace(traceId, "1".repeat(32)) },
  });
  expect(result.headers["x-trace-id"]).toBe(traceId);
  expect(span.setAttributes).toHaveBeenCalledWith(
    expect.objectContaining({
      "request.id": result.headers["x-request-id"],
      "http.route": "/api/:v/orders/:id",
    }),
  );
});
test("aborted response emits exactly one 499", () => {
  const { EventEmitter } = require("node:events");
  const raw = new EventEmitter();
  const reply = { raw, header: jest.fn().mockReturnThis() };
  const addHook = jest.fn();
  registerHttpLogs({ addHook } as never, "read");
  addHook.mock.calls[0][1](
    {
      headers: {},
      params: {},
      routeOptions: { url: "/health" },
      method: "GET",
    },
    reply,
    () => {},
  );
  raw.emit("close");
  raw.emit("close");
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({
    level: "warn",
    status: 499,
    service: "read",
  });
});
test("worker events keep explicit context and only accept allowlisted scalar fields", () => {
  const fallback = requestContext();
  expect(fallback.requestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(fallback.traceId).toMatch(/^[0-9a-f]{32}$/);
  const requestId = randomUUID();
  withRequestContext(fallback, () => {
    logEvent("db.start", {});
    logEvent("order.applied", {
      requestId,
      traceId,
      orderId: 42,
      job: { secret: 1 },
      message: "secret",
    });
  });
  expect(entries[0]).toMatchObject({ ...fallback, event: "db.start" });
  expect(entries[1]).toMatchObject({
    requestId,
    traceId,
    orderId: 42,
    event: "order.applied",
  });
  expect(JSON.stringify(entries)).not.toContain("secret");
});
