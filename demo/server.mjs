import { createServer } from "node:http";
import { readFileSync } from "node:fs";

const page = readFileSync(new URL("./index.html", import.meta.url));
const publicRoutes =
  /^\/api\/v[12]\/(portfolio|instruments|quotes\/[a-z0-9.-]{1,24}|orders(?:\/\d+(?:\/fills)?)?)$/i;
const docs = new Map(
  ["v1", "v2"].map((version) => {
    const input = new URL(`../docs/openapi-${version}.json`, import.meta.url);
    const spec = JSON.parse(readFileSync(input, "utf8"));
    spec.info.description =
      "Live read-only preview with a fixed sample portfolio and historical quotes.";
    spec.servers = [{ url: "/" }];
    spec.security = [];
    for (const [path, item] of Object.entries(spec.paths)) {
      if (!item.get) {
        delete spec.paths[path];
        continue;
      }
      const { servers, security, ...get } = item.get;
      spec.paths[path] = {
        get: {
          ...get,
          parameters: (get.parameters ?? []).filter(
            (p) => p.name.toLowerCase() !== "x-demo-user",
          ),
        },
      };
    }
    return [`/openapi-${version}.json`, JSON.stringify(spec)];
  }),
);

createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
  const respond = (status, type, body) =>
    res.writeHead(status, { "Content-Type": type }).end(body);
  const json = "application/json; charset=utf-8";
  if (req.method !== "GET")
    return respond(405, json, '{"error":"Read-only preview"}');
  if (!req.url?.startsWith("/") || req.url.length > 2048)
    return respond(400, json, '{"error":"Invalid URL"}');
  let url;
  try {
    url = new URL(req.url, "http://preview");
  } catch {
    return respond(400, json, '{"error":"Invalid URL"}');
  }
  if (url.origin !== "http://preview")
    return respond(400, json, '{"error":"Invalid URL"}');
  const { pathname, search } = url;
  if (pathname === "/") return respond(200, "text/html; charset=utf-8", page);
  if (docs.has(pathname)) return respond(200, json, docs.get(pathname));
  if (!publicRoutes.test(pathname) && pathname !== "/health")
    return respond(404, json, '{"error":"Route not available in preview"}');

  try {
    // The public caller cannot choose a destination, upstream headers, or account.
    const upstream = await fetch(`http://read:3000${pathname}${search}`, {
      headers: { "X-Demo-User": "1" },
      redirect: "error",
      signal: AbortSignal.timeout(3500),
    });
    return respond(upstream.status, json, await upstream.text());
  } catch {
    return respond(502, json, '{"error":"Preview backend unavailable"}');
  }
}).listen(3400, "0.0.0.0");
