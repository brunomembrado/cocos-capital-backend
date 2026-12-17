import { NodeSDK } from "@opentelemetry/sdk-node";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";

const sdk = new NodeSDK({
  instrumentations: [
    new HttpInstrumentation({
      // A Fastify hook replaces url.path with the matched route template.
      startIncomingSpanHook: () => ({
        "url.path": "[redacted]",
        "url.query": "[redacted]",
        "user_agent.original": "[redacted]",
        "client.address": "[redacted]",
        "network.peer.address": "[redacted]",
      }),
      startOutgoingSpanHook: () => ({ "url.full": "[redacted]" }),
    }),
    new PgInstrumentation({
      enhancedDatabaseReporting: false,
      // The pg instrumentation can include SQL even with bind values disabled.
      requestHook: (span) => span.setAttribute("db.query.text", "[redacted]"),
    }),
  ],
});
sdk.start();
