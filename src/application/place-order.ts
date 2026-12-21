import { isDeepStrictEqual } from "node:util";
import { assessOrder, cancellationState } from "../domain/execution";
import {
  CommandError,
  type Command,
  type CommandStore,
  type OrderRow,
  type Receipt,
} from "./ports";

export type NewOrder = Omit<OrderRow, "id" | "datetime" | "updated" | "filled">;
export interface TradingSession {
  previous(): Promise<{ body: unknown; result: Receipt } | undefined>;
  ready(): Promise<boolean>;
  instrument(
    ticker: string,
  ): Promise<{ id: number; close: string | null } | undefined>;
  available(asset: number | "ARS"): Promise<string>;
  insert(order: NewOrder): Promise<OrderRow>;
  findForUpdate(orderId: number): Promise<OrderRow | undefined>;
  cancel(orderId: number, status: string): Promise<OrderRow>;
  fill(order: OrderRow): Promise<OrderRow>;
  record(order: OrderRow, body: unknown, receipt: Receipt): Promise<void>;
}
export interface UnitOfWork {
  withLockedAccount(
    command: Command,
    work: (session: TradingSession) => Promise<Receipt>,
  ): Promise<Receipt>;
}

function initialStatus(version: Command["version"], reason: string | null) {
  if (reason) return "REJECTED";
  return version === 2 ? "PENDING" : "NEW";
}

export class PlaceOrder implements CommandStore {
  constructor(private transactions: UnitOfWork) {}
  execute(command: Command) {
    return this.transactions.withLockedAccount(command, async (session) => {
      const payload = [command.order, command.cancelId];
      // A retry must return the original receipt even if the order has since filled.
      const previous = await session.previous();
      if (previous) {
        if (!isDeepStrictEqual(previous.body, payload))
          throw new CommandError("conflict");
        return previous.result;
      }
      const order =
        command.cancelId === null
          ? await this.place(session, command, command.order)
          : await this.cancel(session, command.cancelId);
      const receipt = {
        ...order,
        datetime: order.datetime.toISOString(),
        updated: order.updated.toISOString(),
      };
      await session.record(order, payload, receipt);
      return receipt;
    });
  }

  private async cancel(session: TradingSession, id: number) {
    const order = await session.findForUpdate(id);
    if (!order) throw new CommandError("not_found");
    const status = cancellationState(order.version, order.status);
    if (!status) throw new CommandError("conflict");
    return session.cancel(id, status);
  }

  private async place(
    session: TradingSession,
    { user, version }: Command,
    input: NonNullable<Command["order"]>,
  ) {
    if (version === 2 && !(await session.ready()))
      throw new CommandError("unavailable");
    const instrument = await session.instrument(input.ticker);
    if (!instrument) throw new CommandError("not_found");
    const available = await session.available(
      input.side === "BUY" ? "ARS" : instrument.id,
    );
    const decision = assessOrder(input, instrument.close, available);
    if (decision.size > 2147483647) throw new CommandError("invalid_order");
    const status = initialStatus(version, decision.reason);
    const order = await session.insert({
      ...decision,
      userid: user,
      version,
      instrumentid: instrument.id,
      type: input.type,
      side: input.side,
      status,
    });
    // Only V1 MARKET settles here. V2 waits for a venue report.
    if (status === "NEW" && input.type === "MARKET") return session.fill(order);
    return order;
  }
}
