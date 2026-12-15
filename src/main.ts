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
import { api } from "./adapters/api";
import { localStream } from "./adapters/stream";
import { interval, relay } from "./adapters/worker";
export async function main(env: NodeJS.ProcessEnv) {
  const db = new Pool({
    max: 10,
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
  });
  const role = env.ROLE;
  if (role === "simulator") {
    interval(() => db.query("select simulate()"), 250);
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
    interval(() => db.query("select reconcile()"), 300);
    interval(async () => {
      const result = await db.query("select audit()");
      console.log(JSON.stringify(result.rows[0]));
    }, 15000);
    return;
  }
  const host = env.CACHE_HOST!;
  const redis = env.CACHE_TLS
    ? new Cluster([{ host, port: 6379 }], {
        redisOptions: { tls: {}, password: env.CACHE_PASSWORD },
        enableOfflineQueue: false,
      })
    : new Redis({ host, maxRetriesPerRequest: 1 });
  if (role === "market") {
    interval(() => ingest(db, redis), 60000);
    return;
  }
  const reader = env.READER_HOST
    ? new Pool({ host: env.READER_HOST, max: 5 })
    : db;
  const reads = new Reads(db, reader);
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
  const controllers = api(
    db,
    reads,
    new Cache(redis),
    identity(db, env, verify),
    role === "trading",
  );
  @Module({ controllers })
  class App {}
  const app = await NestFactory.create(
    App,
    new FastifyAdapter({ bodyLimit: 16384 }),
  );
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
      db,
      reads,
    );
  }
  await app.listen(3000, "0.0.0.0");
}
void main(process.env);
