import { handler, broadcast } from "../src/adapters/socket";
import { randomUUID } from "node:crypto";
const mockQuery = jest
  .fn()
  .mockResolvedValue({ rows: [{ userid: 1, version: 1 }] });
jest.mock("pg", () => ({ Pool: jest.fn(() => ({ query: mockQuery })) }));
jest.mock("@aws-sdk/client-secrets-manager", () => ({
  GetSecretValueCommand: jest.fn(),
  SecretsManagerClient: jest.fn(() => ({
    send: async () => ({ SecretString: "{}" }),
  })),
}));
test("socket lifecycle", async () => {
  const invoke = (routeKey: string, channel: string) =>
    handler({
      requestContext: { routeKey, connectionId: "abc" },
      queryStringParameters: { ticket: randomUUID(), channel },
    });
  expect((await invoke("$connect", "orders")).statusCode).toBe(200);
  expect((await invoke("$connect", "unknown")).statusCode).toBe(403);
  expect((await invoke("$disconnect", "")).statusCode).toBe(200);
  expect((await invoke("$default", "")).statusCode).toBe(400);
});
test("push acknowledges revisions, removes stale sockets and retries other failures", async () => {
  const client = {
    send: jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(Object.assign(Error(), { name: "GoneException" }))
      .mockRejectedValueOnce(Error()),
  };
  const db = {
    query: jest.fn().mockResolvedValue({
      rows: [{ connection: "abc", revision: 3, channel: "orders" }],
    }),
  };
  await broadcast(db, client);
  expect(db.query).toHaveBeenLastCalledWith(expect.stringMatching(/^update/), [
    "abc",
    3,
  ]);
  await broadcast(db, client);
  expect(db.query).toHaveBeenLastCalledWith(expect.stringMatching(/^delete/), [
    "abc",
  ]);
  await expect(broadcast(db, client)).rejects.toThrow();
});
