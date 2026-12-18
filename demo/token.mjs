import { createHash, timingSafeEqual } from "node:crypto";

export function constantTimeEqual(supplied, expected) {
  if (typeof supplied !== "string") return false;
  const digest = (value) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(supplied), digest(expected));
}
