import { Pool } from "pg";
import {
  SecretsManagerClient,
  GetSecretValueCommand,
} from "@aws-sdk/client-secrets-manager";
import {
  ApiGatewayManagementApiClient,
  PostToConnectionCommand,
} from "@aws-sdk/client-apigatewaymanagementapi";
import { channel, redeem, snapshot } from "../application/stream";
import { PostgresReads, type Database } from "./postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, lt, gt, sql } from "drizzle-orm";
import { sockets } from "./postgres/schema";
let pool: Database;
export async function handler(event: {
  requestContext: { routeKey: string; connectionId: string };
  queryStringParameters?: Record<string, string>;
}) {
  if (!pool) {
    const creds = await new SecretsManagerClient({}).send(
      new GetSecretValueCommand({ SecretId: process.env.SECRET }),
    );
    pool = drizzle(
      new Pool({
        max: 1,
        password: JSON.parse(creds.SecretString!).password,
      }),
    );
  }
  const { routeKey, connectionId } = event.requestContext;
  if (routeKey === "$disconnect")
    await pool.delete(sockets).where(eq(sockets.connection, connectionId));
  else if (routeKey === "$connect") {
    try {
      const topic = channel.parse(event.queryStringParameters!.channel);
      const { userid, version } = await redeem(
        new PostgresReads(pool, pool),
        event.queryStringParameters!.ticket,
      );
      await pool
        .insert(sockets)
        .values({ connection: connectionId, userid, version, channel: topic });
    } catch {
      return { statusCode: 403 };
    }
  } else return { statusCode: 400 };
  return { statusCode: 200 };
}
export async function broadcast(
  db: Database,
  client: Pick<ApiGatewayManagementApiClient, "send">,
) {
  const reads = new PostgresReads(db, db);
  const rows = await db
    .select()
    .from(sockets)
    .where(
      and(
        gt(sockets.revision, sockets.delivered),
        gt(sockets.expires, sql`now()`),
        lt(sockets.expires, sql`now()+interval '599 seconds'`),
      ),
    )
    .orderBy(sockets.expires)
    .limit(50);
  await Promise.all(
    rows.map(async (s) => {
      const data = await snapshot(reads, s.userid, s.version, s.channel);
      try {
        await client.send(
          new PostToConnectionCommand({
            ConnectionId: s.connection,
            Data: Buffer.from(data),
          }),
        );
        await db
          .update(sockets)
          .set({ delivered: sql`greatest(${sockets.delivered},${s.revision})` })
          .where(eq(sockets.connection, s.connection));
      } catch (e) {
        if (!(e instanceof Error && e.name === "GoneException")) throw e;
        await db.delete(sockets).where(eq(sockets.connection, s.connection));
      }
    }),
  );
}
