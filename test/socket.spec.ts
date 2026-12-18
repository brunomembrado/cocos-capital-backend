import { database } from "./database";
import pg from "pg";
const { db, pool } = database("sockets");
import { handler, broadcast } from "../src/adapters/socket";
import { randomUUID } from "node:crypto";
jest.mock("@aws-sdk/client-secrets-manager", () => ({
  GetSecretValueCommand: jest.fn(),
  SecretsManagerClient: jest.fn(() => ({
    send: async () => ({ SecretString: "{}" }),
  })),
}));
test("socket lifecycle", async () => {
  const token = randomUUID();
  await pool.query("insert into tickets(token,userid,version) values($1,1,1)", [
    token,
  ]);
  const factory = jest.spyOn(pg, "Pool").mockImplementation(() => pool);
  const invoke = (routeKey: string, channel: string) =>
    handler({
      requestContext: { routeKey, connectionId: "abc" },
      queryStringParameters: { ticket: token, channel },
    });
  expect((await invoke("$connect", "orders")).statusCode).toBe(200);
  expect((await invoke("$connect", "unknown")).statusCode).toBe(403);
  expect((await invoke("$disconnect", "")).statusCode).toBe(200);
  expect((await invoke("$default", "")).statusCode).toBe(400);
  factory.mockRestore();
});
test("push acknowledges revisions, removes stale sockets and retries other failures", async () => {
  const client = {
    send: jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(Object.assign(Error(), { name: "GoneException" }))
      .mockRejectedValueOnce(Error()),
  };
  const subscribe = () =>
    pool.query(
      "insert into sockets(connection,userid,version,channel,expires) values('abc',1,1,'orders',now()+interval '3 minutes')",
    );
  await subscribe();
  await broadcast(db, client);
  expect(
    (await pool.query("select delivered from sockets")).rows[0].delivered,
  ).toBe("1");
  await pool.query("update sockets set revision=2");
  await broadcast(db, client);
  expect((await pool.query("select * from sockets")).rowCount).toBe(0);
  await subscribe();
  await expect(broadcast(db, client)).rejects.toThrow();
});
