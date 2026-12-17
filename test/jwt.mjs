// Executed only inside a disposable Compose network. The issuer and signing
// keys exist only for this process. The production image runs unmodified.
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { fork } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import pg from "pg";

const { publicKey, privateKey } = await generateKeyPair("RS256");
const key = {
  ...(await exportJWK(publicKey)),
  kid: "test",
  alg: "RS256",
  use: "sig",
};
const jwks = createServer((req, res) => {
  if (req.url !== "/.well-known/jwks.json") return res.writeHead(404).end();
  res
    .writeHead(200, { "content-type": "application/json" })
    .end(JSON.stringify({ keys: [key] }));
});
jwks.listen(0, "127.0.0.1");
await once(jwks, "listening");
const issuer = "http://127.0.0.1:" + jwks.address().port;
const db = new pg.Client();
const api = fork("dist/main.js", [], {
  execArgv: [],
  silent: true,
  env: {
    ...process.env,
    ISSUER: issuer,
    CLIENT_ID: "demo",
    NODE_ENV: "production",
    AWS_EXECUTION_ENV: "AWS_ECS_FARGATE",
  },
});
let logs = "";
for (const stream of [api.stdout, api.stderr])
  stream.on("data", (data) => {
    logs += data.toString();
  });
const url = "http://127.0.0.1:3000";
const sign = (claims = {}, signingKey = privateKey) =>
  new SignJWT({
    iss: issuer,
    exp: Math.floor(Date.now() / 1000) + 120,
    sub: "test-account",
    token_use: "access",
    client_id: "demo",
    scope: "openid trading/access",
    ...claims,
  })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .sign(signingKey);
const call = async (token, expected) => {
  const reply = await fetch(url + "/api/v1/orders", {
    method: "POST",
    headers: {
      "x-demo-user": "1",
      ...(token ? { authorization: "Bearer " + token } : {}),
      "content-type": "application/json",
      "idempotency-key": "jwt-e2e",
    },
    body: JSON.stringify({
      ticker: "PAMP",
      size: 1,
      type: "MARKET",
      side: "BUY",
    }),
  });
  assert.equal(reply.status, expected);
  assert.ok(reply.headers.get("x-trace-id"));
  return reply.json();
};
try {
  await db.connect();
  await db.query(
    "insert into identities(subject,userid) values('test-account',2)",
  );
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(url + "/health")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await sleep(100);
  }
  await call(undefined, 401);
  for (const bad of [
    { iss: "other" },
    { exp: 1 },
    { token_use: "id" },
    { client_id: "other" },
    { sub: "unmapped" },
    { scope: "openid" },
  ])
    await call(await sign(bad), 401);
  await call(await sign({}, (await generateKeyPair("RS256")).privateKey), 401);
  const valid = await sign();
  assert.equal((await call(valid, 201)).userid, 2);
  await sleep(50);
  assert.ok(
    !logs.includes(valid) &&
      !logs.includes("jwt-e2e") &&
      !logs.includes("test-account"),
  );
  assert.equal(
    logs.split("\n").filter((line) => line.includes('"status":401')).length,
    8,
  );
  console.log(
    "PASS · RS256, expiration, issuer, signature, client, scope, account binding and redaction",
  );
} finally {
  api.kill();
  jwks.close();
  await db.end();
}
