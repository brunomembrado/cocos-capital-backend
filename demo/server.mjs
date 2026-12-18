import { constantTimeEqual } from "./token.mjs";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";

const page = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const readOrigin = process.env.DEMO_READ_URL ?? "http://read:3000";
const writeOrigin = process.env.DEMO_WRITE_URL;
const writeKey = process.env.DEMO_WRITE_KEY;
const writable = Boolean(writeOrigin && writeKey && writeKey.length >= 24);
if (writeOrigin && !writable)
  throw Error("A demo write key of at least 24 characters is required");

const publicRoutes =
  /^\/api\/v[12]\/(portfolio|instruments|quotes\/[a-z0-9.-]{1,24}|orders(?:\/\d+(?:\/fills)?)?)$/i;
const writeRoutes = /^\/api\/v[12]\/orders(?:\/\d+\/cancel)?$/;
const docs = new Map(
  ["v1", "v2"].map((version) => {
    const input = new URL(`../docs/openapi-${version}.json`, import.meta.url);
    const spec = JSON.parse(readFileSync(input, "utf8"));
    spec.info.description = writable
      ? "Historical quotes and a shared simulated portfolio. Use Authorize with the demo key to place or cancel simulated orders. The sandbox resets when restarted."
      : "Read-only preview with a fixed sample portfolio and historical quotes.";
    spec.servers = [{ url: "/" }];
    spec.security = [];
    spec.components.securitySchemes = writable
      ? { demoKey: { type: "apiKey", in: "header", name: "X-Demo-Key" } }
      : {};
    for (const [path, item] of Object.entries(spec.paths)) {
      const operations = Object.entries(item).flatMap(([method, operation]) => {
        const canWrite =
          writable &&
          method === "post" &&
          /\/orders(?:\/\{id\}\/cancel)?$/.test(path);
        if (method !== "get" && !canWrite) return [];
        const { servers, security, ...shape } = operation;
        return [
          [
            method,
            {
              ...shape,
              parameters: (shape.parameters ?? []).filter(
                (p) => p.name.toLowerCase() !== "x-demo-user",
              ),
              security: canWrite ? [{ demoKey: [] }] : [],
            },
          ],
        ];
      });
      if (operations.length) spec.paths[path] = Object.fromEntries(operations);
      else delete spec.paths[path];
    }
    return [`/openapi-${version}.json`, JSON.stringify(spec)];
  }),
);

const writesPerMinute = 20;
let usedWrites = 0;
let minute = 0;

createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
  const respond = (status, type, body) =>
    res.writeHead(status, { "Content-Type": type }).end(body);
  const json = "application/json; charset=utf-8";
  const fail = (status, error) =>
    respond(status, json, JSON.stringify({ error }));
  if (!req.url?.startsWith("/") || req.url.length > 2048)
    return fail(400, "Invalid URL");
  let url;
  try {
    url = new URL(req.url, "http://preview");
  } catch {
    return fail(400, "Invalid URL");
  }
  if (url.origin !== "http://preview") return fail(400, "Invalid URL");
  const { pathname, search } = url;
  const write = req.method === "POST";
  if (write) {
    if (!writable) return fail(405, "Read-only preview");
    if (!writeRoutes.test(pathname)) return fail(404, "Route not available");
    if (!constantTimeEqual(req.headers["x-demo-key"], writeKey))
      return fail(401, "Use the demo key in Swagger Authorize");
    const now = Math.floor(Date.now() / 60000);
    if (minute !== now) {
      minute = now;
      usedWrites = 0;
    }
    if (++usedWrites > writesPerMinute)
      return fail(429, "Demo write limit reached. Try again in a minute.");
  } else {
    if (req.method !== "GET") return fail(405, "Method not available");
    if (pathname === "/") {
      return respond(
        200,
        "text/html; charset=utf-8",
        page.replace(
          "Try the portfolio, instrument search and historical quotes against the live read-only preview.",
          writable
            ? "Explore live API responses. Use Authorize with the demo key to place or cancel simulated orders."
            : "Try the portfolio, instrument search and historical quotes against the live read-only preview.",
        ),
      );
    }
    if (docs.has(pathname)) return respond(200, json, docs.get(pathname));
    if (!publicRoutes.test(pathname) && pathname !== "/health")
      return fail(404, "Route not available");
  }

  try {
    const headers = { "X-Demo-User": "1" };
    let body;
    if (write) {
      const key = req.headers["idempotency-key"];
      if (typeof key !== "string" || !/^[\w-]{1,64}$/.test(key))
        return fail(400, "Provide a unique Idempotency-Key");
      headers["Idempotency-Key"] = key;
      const chunks = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > 8192) {
          req.resume();
          return fail(413, "Request too large");
        }
        chunks.push(chunk);
      }
      if (size) {
        body = Buffer.concat(chunks);
        headers["Content-Type"] = "application/json";
      }
    }
    const upstream = await fetch(
      `${write ? writeOrigin : readOrigin}${pathname}${write ? "" : search}`,
      {
        method: req.method,
        headers,
        body,
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      },
    );
    if (pathname === "/health" && writable) {
      const trading = await fetch(writeOrigin + "/health", {
        signal: AbortSignal.timeout(2000),
      });
      if (!trading.ok) return fail(503, "Trading API is starting");
    }
    return respond(upstream.status, json, await upstream.text());
  } catch {
    return fail(502, "Preview backend unavailable");
  }
}).listen(Number(process.env.PORT ?? 3400), "0.0.0.0");
