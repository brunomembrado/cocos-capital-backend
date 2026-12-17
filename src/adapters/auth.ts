import { UnauthorizedException } from "@nestjs/common";
import type { Access } from "../application/ports";
import { id } from "../domain/order";
export function identity(
  access: Pick<Access, "userForSubject">,
  env: NodeJS.ProcessEnv,
  verify: (token: string) => Promise<{
    sub?: string;
    token_use?: unknown;
    client_id?: unknown;
    scope?: unknown;
  }>,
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
      const { sub, token_use, client_id, scope } = await verify(
        String(headers.authorization).replace(/^Bearer /, ""),
      );
      if (
        !sub ||
        token_use !== "access" ||
        !env.CLIENT_ID ||
        client_id !== env.CLIENT_ID ||
        typeof scope !== "string" ||
        !scope.split(" ").includes("trading/access")
      )
        throw Error();
      return id.parse(await access.userForSubject(sub));
    } catch {
      throw new UnauthorizedException();
    }
  };
}
