import { Controller, Get, Post, Req, HttpException } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { Reads } from "../application/reads";
import type { Trading } from "../application/trading";
import { CommandError, type Access, type Version } from "../application/ports";

type Request = Pick<
  FastifyRequest<{
    Params: { v: unknown; id?: unknown; ticker?: unknown };
    Querystring: { q?: unknown; cursor?: unknown };
  }>,
  "headers" | "params" | "query" | "body"
>;
type Authenticate = (r: Request) => Promise<number>;
const commandStatus = {
  not_found: 404,
  conflict: 409,
  invalid_order: 422,
  unavailable: 503,
};
const versions = z.enum(["v1", "v2"]);

async function handle(
  auth: Authenticate,
  r: Request,
  action: (user: number, version: Version) => Promise<unknown>,
) {
  try {
    const version = versions.parse(r.params.v) === "v1" ? 1 : 2;
    const data = await action(await auth(r), version);
    if (data === undefined) throw new HttpException("Not found", 404);
    return data;
  } catch (error) {
    if (error instanceof z.ZodError)
      throw new HttpException("Invalid request", 400);
    if (error instanceof CommandError)
      throw new HttpException(error.reason, commandStatus[error.reason]);
    throw error;
  }
}

export function readController(reads: Reads, auth: Authenticate) {
  @Controller("api/:v")
  class ReadController {
    @Get("portfolio") portfolio(@Req() r: Request) {
      return handle(auth, r, (u, v) => reads.portfolio(u, v));
    }
    @Get("instruments") instruments(@Req() r: Request) {
      return handle(auth, r, () => reads.search(r.query.q));
    }
    @Get("quotes/:ticker") quotes(@Req() r: Request) {
      return handle(auth, r, () => reads.quote(r.params.ticker));
    }
    @Get("orders") orders(@Req() r: Request) {
      return handle(auth, r, (u, v) => reads.orders(u, v, r.query.cursor));
    }
    @Get("orders/:id") single(@Req() r: Request) {
      return handle(auth, r, (u, v) => reads.order(u, v, r.params.id));
    }
    @Get("orders/:id/fills") executions(@Req() r: Request) {
      return handle(auth, r, (u, v) => reads.fills(u, v, r.params.id));
    }
    @Post("tickets") tickets(@Req() r: Request) {
      return handle(auth, r, (u, v) => reads.issueTicket(u, v));
    }
  }
  return ReadController;
}
export function tradingController(trading: Trading, auth: Authenticate) {
  @Controller("api/:v")
  class WriteController {
    @Post(["orders", "orders/:id/cancel"]) submit(@Req() r: Request) {
      return handle(auth, r, (u, v) =>
        trading.submit(u, v, r.headers["idempotency-key"], r.body, r.params.id),
      );
    }
  }
  return WriteController;
}
export function healthController(access: Pick<Access, "check">) {
  @Controller()
  class Health {
    @Get("health") async health() {
      await access.check();
      return { ok: true };
    }
  }
  return Health;
}
