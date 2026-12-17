import { z } from "zod";
import { id, order } from "../domain/order";
import type { CommandStore, Version } from "./ports";
import { logEvent, requestContext } from "./request-context";

const idempotencyKey = z.string().regex(/^[\w.:-]{1,128}$/);

export class Trading {
  constructor(private store: CommandStore) {}
  async submit(
    user: number,
    version: Version,
    key: unknown,
    body: unknown,
    cancelId?: unknown,
  ) {
    const context = requestContext();
    const command =
      cancelId === undefined
        ? { order: order.parse(body), cancelId: null }
        : { order: null, cancelId: id.parse(cancelId) };
    const receipt = await this.store.execute({
      user,
      version,
      context,
      key: idempotencyKey.parse(key),
      ...command,
    });
    logEvent("order.receipt", {
      ...context,
      orderId: receipt.id,
      version,
      status: receipt.status,
    });
    return receipt;
  }
}
