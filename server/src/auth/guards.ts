import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { resolveSession, sessionCookieName, setSessionCookie } from "./sessions.js";

export type AuthUser = { id: string; username: string; role: "admin" | "editor" };

declare module "fastify" {
  interface FastifyRequest {
    user?: AuthUser;
  }
}

export type Guards = {
  requireUser: preHandlerAsyncHookHandler;
  requireAdmin: preHandlerAsyncHookHandler;
};

export function sessionToken(
  req: FastifyRequest,
  config: Pick<Config, "nodeEnv" | "port">,
): string | undefined {
  const raw = req.cookies[sessionCookieName(config)];
  return raw && raw.length > 0 ? raw : undefined;
}

export function createGuards(deps: { db: Db; config: Config }): Guards {
  const { db, config } = deps;

  /** Resolves the session into req.user. Returns false after sending a 401. */
  async function authenticate(req: FastifyRequest, reply: FastifyReply): Promise<boolean> {
    const token = sessionToken(req, config);
    const resolved = token ? await resolveSession(db, token) : null;
    if (!token || !resolved) {
      await reply.code(401).send({ error: "unauthenticated" });
      return false;
    }
    req.user = resolved.user;
    if (resolved.renewedUntil) setSessionCookie(reply, config, token, resolved.renewedUntil);
    return true;
  }

  const requireUser: preHandlerAsyncHookHandler = async (req, reply) => {
    if (!(await authenticate(req, reply))) return reply;
  };

  const requireAdmin: preHandlerAsyncHookHandler = async (req, reply) => {
    if (!(await authenticate(req, reply))) return reply;
    if (req.user?.role !== "admin") {
      await reply.code(403).send({ error: "forbidden" });
      return reply;
    }
  };

  return { requireUser, requireAdmin };
}
