import { createServer } from "node:http";
import { z } from "zod";
import { venueRequest, type Venue } from "../application/venue";
import { simulate } from "../domain/execution";

const outcome = z.object({
  key: z.string(),
  report: z
    .object({
      id: z.string(),
      orderid: z.number().int().positive(),
      qty: z.number().int().nonnegative(),
      price: z
        .string()
        .regex(/^\d+(\.\d{1,2})?$/)
        .nullable(),
    })
    .nullable(),
});

export function httpVenue(url: string): Venue {
  return {
    async execute(request) {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": request.key,
        },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(2000),
      });
      if (!response.ok) throw Error("Venue unavailable");
      const result = outcome.parse(await response.json());
      if (
        result.key !== request.key ||
        (result.report &&
          (result.report.id !== request.key ||
            result.report.orderid !== request.order.id))
      ) {
        throw Error("Venue returned an unrelated result");
      }
      return result.report;
    },
  };
}

// The demo venue computes the same response for the same frozen request,
// including after a restart. It has no access to the broker's database.
export function venueServer() {
  return createServer(async (req, res) => {
    try {
      if (req.method !== "POST" || req.url !== "/execute") {
        res.writeHead(404).end();
        return;
      }
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) throw Error("Oversized command");
      }
      const { key, order, close } = venueRequest.parse(JSON.parse(body));
      if (req.headers["idempotency-key"] !== key) throw Error("Key mismatch");
      const fill = simulate(order, close);
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ key, report: fill && { ...fill, id: key } }));
    } catch {
      res.writeHead(400).end();
    }
  });
}
