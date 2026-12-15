import { Controller, Get, Post, Req, HttpException } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { order, id, ticker } from "../domain/order";
import { Reads, Database } from "../application/reads";
import { Cache } from "./cache";

type Request = Pick<FastifyRequest, "headers" | "params" | "query" | "body">;
export function api(
  db: Database,
  reads: Reads,
  cache: Cache,
  auth: (r: Request) => Promise<number>,
  write: boolean,
) {
  async function handle(
    r: Request,
    action: (u: number, v: number, p: any, q: any) => Promise<unknown>,
  ) {
    try {
      const params = r.params as any;
      const v = z.enum(["v1", "v2"]).parse(params.v);
      const data = await action(
        await auth(r),
        Number(v.slice(1)),
        params,
        r.query,
      );
      if (!data) throw new HttpException("Not found", 404);
      return data;
    } catch (e: any) {
      if (e instanceof z.ZodError)
        throw new HttpException("Invalid request", 400);
      if (["P0404", "P0409", "P0422"].includes(e.code))
        throw new HttpException(e.message, Number(e.code.slice(2)));
      throw e;
    }
  }
  @Controller("api/:v")
  class ReadController {
    @Get("portfolio") portfolio(@Req() r: Request) {
      return handle(r, (u, v) => reads.portfolio(u, v));
    }
    @Get("instruments") instruments(@Req() r: Request) {
      return handle(r, async (_, v, p, q) => {
        const term = z
          .string()
          .trim()
          .min(1)
          .max(64)
          .regex(/^[\p{L}\p{N} .&-]+$/u)
          .parse(q.q)
          .toLowerCase();
        return cache.read("search:" + term, 60, () => reads.search(term));
      });
    }
    @Get("quotes/:ticker") quotes(@Req() r: Request) {
      return handle(r, async (_, v, p) => {
        const t = ticker.parse(p.ticker);
        return cache.read("quote:" + t, 5, () => reads.quote(t));
      });
    }
    @Get("orders") orders(@Req() r: Request) {
      return handle(r, (u, v, p, q) =>
        reads.orders(u, v, id.default(2147483647).parse(q.cursor)),
      );
    }
    @Get("orders/:id") single(@Req() r: Request) {
      return handle(r, (u, v, p) => reads.order(u, v, id.parse(p.id)));
    }
    @Get("orders/:id/fills") executions(@Req() r: Request) {
      return handle(r, async (u, v, p) =>
        v === 2 ? reads.fills(u, id.parse(p.id)) : undefined,
      );
    }
    @Post("tickets") tickets(@Req() r: Request) {
      return handle(
        r,
        async (u, v) =>
          (
            await db.query(
              "insert into tickets(userid,version) values($1,$2) returning token,expires",
              [u, v],
            )
          ).rows[0],
      );
    }
  }
  @Controller("api/:v")
  class WriteController {
    @Post(["orders", "orders/:id/cancel"]) submit(@Req() r: Request) {
      return handle(r, async (u, v, p) => {
        const key = z
          .string()
          .regex(/^[\w.:-]{1,128}$/)
          .parse(r.headers["idempotency-key"]);
        const args = [
          u,
          v,
          key,
          p.id ? null : order.parse(r.body),
          p.id ? id.parse(p.id) : null,
        ];
        return (await db.query("select trade($1,$2,$3,$4,$5) result", args))
          .rows[0].result;
      });
    }
  }
  @Controller()
  class Health {
    @Get("health") async health() {
      await db.query("select 1");
      return { ok: true };
    }
  }
  return [write ? WriteController : ReadController, Health];
}
