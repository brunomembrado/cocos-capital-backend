import { UnauthorizedException } from "@nestjs/common";
import { Database } from "../application/reads";
import { id } from "../domain/order";
export function identity(
  db: Database,
  env: NodeJS.ProcessEnv,
  verify: (
    token: string,
  ) => Promise<{ sub?: string; token_use?: unknown; client_id?: unknown }>,
) {
  const local =
    env.MODE === "local" &&
    !env.AWS_EXECUTION_ENV &&
    env.NODE_ENV !== "production";
  return async ({
    headers,
  }: {
    headers: Record<string, string | string[] | undefined>;
  }) => {
    if (local) return id.parse(headers["x-demo-user"] ?? 1);
    try {
      const { sub, token_use, client_id } = await verify(
        String(headers.authorization).replace(/^Bearer /, ""),
      );
      if (
        !sub ||
        token_use !== "access" ||
        !env.CLIENT_ID ||
        client_id !== env.CLIENT_ID
      )
        throw Error();
      return id.parse(
        (
          await db.query("select userid from identities where subject=$1", [
            sub,
          ])
        ).rows[0].userid,
      );
    } catch {
      throw new UnauthorizedException();
    }
  };
}
