import { readFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import Ajv from "ajv/dist/2020.js";

const ajv = new Ajv();
const operations = new Map();
const pending = new Set();
for (const version of ["v1", "v2"]) {
  const spec = JSON.parse(
    readFileSync(
      new URL("../docs/openapi-" + version + ".json", import.meta.url),
    ),
  );
  for (const [path, methods] of Object.entries(spec.paths)) {
    for (const [method, operation] of Object.entries(methods)) {
      const key = method + " " + path;
      const status = method === "post" ? 201 : 200;
      const schema =
        operation.responses[status].content["application/json"].schema;
      operations.set(key, ajv.compile(schema));
      pending.add(key);
    }
  }
}

export function checkContract(path, method, response) {
  const route = path
    .split("?")[0]
    .replace(/\/orders\/\d+/, "/orders/{id}")
    .replace(/\/quotes\/[^/]+$/, "/quotes/{ticker}");
  const key = method + " /api/" + route;
  const validate = operations.get(key);
  assert.ok(validate, "Undocumented endpoint " + key);
  assert.ok(validate(response), key + " " + ajv.errorsText(validate.errors));
  pending.delete(key);
}
export function assertAllExercised() {
  assert.deepEqual([...pending], []);
  console.log(
    "PASS · " + operations.size + " HTTP operations checked against OpenAPI",
  );
}
