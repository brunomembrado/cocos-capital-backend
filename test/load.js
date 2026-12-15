import http from "k6/http";
import { check, sleep } from "k6";
export const options = {
  vus: 20,
  duration: "30s",
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<250"],
  },
};
export default function () {
  const base = __ENV.BASE || "http://127.0.0.1:3301";
  for (const path of ["instruments?q=banco", "portfolio", "quotes/PAMP"])
    check(http.get(base + "/api/v1/" + path), { ok: (r) => r.status === 200 });
  sleep(0.25);
}
