import { ConsoleLogger } from "@nestjs/common";
import { trace, isValidTraceId } from "@opentelemetry/api";
import { randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { logEvent, withRequestContext } from "../application/request-context";

// Nest otherwise emits the full exception and stack for unhandled errors,
// including database details. The HTTP completion log carries the status.
export class SafeNestLogger extends ConsoleLogger {
  override error() {
    logEvent("nest.error", { level: "error" });
  }
}

function parentTrace(header: string | string[] | undefined) {
  if (typeof header !== "string") return;
  const match = /^00-([a-f0-9]{32})-([a-f0-9]{16})-[a-f0-9]{2}$/.exec(header);
  if (match && isValidTraceId(match[1]) && match[2] !== "0000000000000000")
    return match[1];
}

export function registerHttpLogs(server: FastifyInstance, service: string) {
  server.addHook("onRequest", (request, reply, done) => {
    const span = trace.getActiveSpan();
    const active = span?.spanContext().traceId ?? "";
    const traceId = isValidTraceId(active)
      ? active
      : (parentTrace(request.headers.traceparent) ??
        randomBytes(16).toString("hex"));
    const supplied = request.headers["x-request-id"];
    const requestId =
      typeof supplied === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(supplied)
        ? supplied
        : randomUUID();
    const ids = { requestId, traceId };
    const route = request.routeOptions.url ?? "unmatched";
    const method = request.method;
    const version = (request.params as { v?: string }).v;
    span?.setAttributes({
      "request.id": requestId,
      "http.route": route,
      "url.path": route,
    });
    reply.header("x-request-id", requestId).header("x-trace-id", traceId);
    const start = performance.now();
    // ServerResponse.close also fires on a premature client disconnect. Capture
    // the IDs here since the callback may execute outside the request context.
    let finished = false;
    reply.raw.once("finish", () => {
      finished = true;
    });
    reply.raw.once("close", () => {
      const status = finished ? reply.statusCode : 499;
      logEvent("http.request", {
        ...ids,
        service,
        method,
        route,
        version: version === "v1" || version === "v2" ? version : undefined,
        status,
        level: status >= 500 ? "error" : status >= 400 ? "warn" : "info",
        durationMs: Number((performance.now() - start).toFixed(2)),
      });
    });
    withRequestContext(ids, done);
  });
}
