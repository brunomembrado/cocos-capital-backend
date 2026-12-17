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
import type { Session } from "../application/ports";
let pool: Pool;
export async function handler(event: {
  requestContext: { routeKey: string; connectionId: string };
  queryStringParameters?: Record<string, string>;
}) {
  if (!pool) {
    const creds = await new SecretsManagerClient({}).send(
      new GetSecretValueCommand({ SecretId: process.env.SECRET }),
    );
    pool = new Pool({
      max: 1,
      password: JSON.parse(creds.SecretString!).password,
    });
  }
  const { routeKey, connectionId } = event.requestContext;
  if (routeKey === "$disconnect")
    await pool.query("delete from sockets where connection=$1", [connectionId]);
  else if (routeKey === "$connect") {
    try {
      const topic = channel.parse(event.queryStringParameters!.channel);
      const { userid, version } = await redeem(
        new PostgresReads(pool, pool),
        event.queryStringParameters!.ticket,
      );
      await pool.query(
        "insert into sockets(connection,userid,version,channel) values($1,$2,$3,$4)",
        [connectionId, userid, version, topic],
      );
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
  const { rows } = await db.query<
    Session & { connection: string; revision: string; channel: string }
  >(
    "select * from sockets where revision>delivered and expires>now() and expires<now()+interval '599 seconds' order by expires limit 50",
  );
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
        await db.query(
          "update sockets set delivered=greatest(delivered,$2) where connection=$1",
          [s.connection, s.revision],
        );
      } catch (e) {
        if (!(e instanceof Error && e.name === "GoneException")) throw e;
        await db.query("delete from sockets where connection=$1", [
          s.connection,
        ]);
      }
    }),
  );
}
