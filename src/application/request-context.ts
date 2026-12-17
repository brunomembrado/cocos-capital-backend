import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes, randomUUID } from "node:crypto";

export type RequestContext = Readonly<{ requestId: string; traceId: string }>;
const contexts = new AsyncLocalStorage<RequestContext>();

export function requestContext(): RequestContext {
  return (
    contexts.getStore() ?? {
      requestId: randomUUID(),
      traceId: randomBytes(16).toString("hex"),
    }
  );
}

export function withRequestContext<T>(context: RequestContext, fn: () => T): T {
  return contexts.run(context, fn);
}

// Only scalar operational metadata is loggable. In particular, never serialize
// arbitrary exceptions, SQL arguments, HTTP headers, URLs, or message bodies.
const allowedFields = new Set([
  "requestId",
  "traceId",
  "orderId",
  "eventId",
  "version",
  "status",
  "durationMs",
  "level",
  "service",
  "errorCode",
  "audit",
  "job",
  "count",
  "attempt",
  "method",
  "route",
]);

export function logEvent(event: string, fields: Record<string, unknown>) {
  const safe = Object.fromEntries(
    Object.entries(fields).filter(
      ([key, value]) =>
        allowedFields.has(key) &&
        (typeof value === "string" || typeof value === "number"),
    ),
  );
  console.log(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      service: process.env.ROLE ?? "local",
      level: "info",
      event,
      ...contexts.getStore(),
      ...safe,
    }),
  );
}
