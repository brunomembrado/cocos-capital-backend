import { registerHttpLogs, SafeNestLogger } from "./adapters/http-logs";
import { broadcast } from "./adapters/socket";
import { ApiGatewayManagementApiClient } from "@aws-sdk/client-apigatewaymanagementapi";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Pool, Client } from "pg";
import { Redis, Cluster } from "ioredis";
import { WebSocketServer } from "ws";
import { EventEmitter } from "node:events";
import { SQSClient } from "@aws-sdk/client-sqs";
import { Reads } from "./application/reads";
import { Cache, ingest } from "./adapters/cache";
import { identity } from "./adapters/auth";
import {
  readController,
  tradingController,
  healthController,
} from "./adapters/api";
import { PostgresAccess, PostgresReads, audit } from "./adapters/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { PlaceOrder } from "./application/place-order";
import { PostgresUnitOfWork } from "./adapters/postgres/unit-of-work";
import { Trading } from "./application/trading";
import { logEvent } from "./application/request-context";
import { localStream } from "./adapters/stream";
import { interval, relay, runStep } from "./adapters/worker";
import { httpVenue, venueServer } from "./adapters/venue";
function cacheConnection(env: NodeJS.ProcessEnv) {
  const host = env.CACHE_HOST!;
  return env.CACHE_TLS
    ? new Cluster([{ host, port: 6379 }], {
        redisOptions: { tls: {}, password: env.CACHE_PASSWORD },
        enableOfflineQueue: false,
      })
    : new Redis({ host, maxRetriesPerRequest: 1 });
}
export async function main(env: NodeJS.ProcessEnv) {
  const role = env.ROLE;
  if (role === "venue") {
    venueServer().listen(3100, env.VENUE_BIND ?? "0.0.0.0");
    return;
  }
  const db = drizzle(
    new Pool({
      max: 10,
      connectionTimeoutMillis: 5000,
      statement_timeout: 5000,
    }),
  );
  if (role === "simulator") {
    const venue = httpVenue(env.VENUE_URL ?? "http://127.0.0.1:3100/execute");
    interval(() => runStep(db, "simulate", null, venue), 250);
    return;
  }
  if (role === "execution") {
    if (env.WS_ENDPOINT) {
      const gateway = new ApiGatewayManagementApiClient({
        endpoint: env.WS_ENDPOINT,
      });
      interval(() => broadcast(db, gateway), 500);
    }
    if (env.QUEUE) {
      const sqs = new SQSClient({});
      interval(() => relay(db, sqs, env.QUEUE!), 100);
    }
    interval(() => runStep(db, "reconcile"), 300);
    interval(async () => {
      const discrepancies = await audit(db);
      logEvent("ledger.audit", {
        audit: discrepancies,
        level: discrepancies > 0 ? "error" : "info",
      });
    }, 15000);
    return;
  }
  if (role === "market") {
    const redis = cacheConnection(env);
    interval(() => ingest(db, redis), 60000);
    return;
  }
  const reader =
    role === "read" && env.READER_HOST
      ? drizzle(
          new Pool({
            host: env.READER_HOST,
            max: 5,
            connectionTimeoutMillis: 5000,
            statement_timeout: 5000,
          }),
        )
      : db;
  const reads = new PostgresReads(db, reader);
  const issuer = env.ISSUER;
  let verify = async (_token: string): Promise<{ sub?: string }> => {
    throw Error("Missing issuer");
  };
  if (issuer) {
    const { createRemoteJWKSet, jwtVerify } = await import("jose");
    const keys = createRemoteJWKSet(new URL(issuer + "/.well-known/jwks.json"));
    verify = async (token) =>
      (
        await jwtVerify(token, keys, {
          issuer,
          algorithms: ["RS256"],
          requiredClaims: ["exp", "sub"],
        })
      ).payload;
  }
  const access = new PostgresAccess(db);
  const auth = identity(access, env, verify);
  const controllers = [
    healthController(access),
    role === "trading"
      ? tradingController(
          new Trading(new PlaceOrder(new PostgresUnitOfWork(db))),
          auth,
        )
      : readController(new Reads(reads, new Cache(cacheConnection(env))), auth),
  ];
  @Module({ controllers })
  class App {}
  const adapter = new FastifyAdapter({ bodyLimit: 16384 });
  registerHttpLogs(
    adapter.getInstance(),
    role === "trading" ? "trading" : "read",
  );
  const app = await NestFactory.create(App, adapter, {
    logger: new SafeNestLogger({ json: true }),
  });
  if (role === "read" && env.MODE === "local") {
    const changes = new EventEmitter();
    const client = new Client();
    await client.connect();
    await client.query("LISTEN changes");
    client.on("notification", (msg) => changes.emit(msg.payload!));
    localStream(
      new WebSocketServer({
        server: app.getHttpServer(),
        path: "/ws",
        maxPayload: 1024,
      }),
      changes,
      reads,
    );
  }
  await app.listen(Number(env.API_PORT ?? 3000), env.API_BIND ?? "0.0.0.0");
}
void main(process.env);
