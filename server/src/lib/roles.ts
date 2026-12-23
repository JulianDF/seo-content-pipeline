import type { ModelRole } from "@scp/shared";
import {
  RoleDisabledError,
  RoleNotConfiguredError,
  StoredKeyUnreadableError,
} from "../llm/errors.js";
import { resolveRole } from "../llm/roles.js";
import type { AppContext } from "../modules/types.js";

/** True when a model role can run now (enabled, provider has a key). No provider call is made. */
export async function roleUsable(
  ctx: Pick<AppContext, "db" | "config" | "adapters">,
  siteId: string,
  role: ModelRole,
): Promise<boolean> {
  try {
    await resolveRole({ db: ctx.db, config: ctx.config, adapters: ctx.adapters }, siteId, role);
    return true;
  } catch (err) {
    if (
      err instanceof RoleDisabledError ||
      err instanceof RoleNotConfiguredError ||
      err instanceof StoredKeyUnreadableError
    ) {
      return false;
    }
    throw err;
  }
}

/**
 * True when a model role can run now and its provider offers hosted web search, so a structured
 * call for the role can be given search. No provider call is made.
 */
export async function roleCanSearch(
  ctx: Pick<AppContext, "db" | "config" | "adapters">,
  siteId: string,
  role: ModelRole,
): Promise<boolean> {
  if (!(await roleUsable(ctx, siteId, role))) return false;
  const r = await resolveRole(
    { db: ctx.db, config: ctx.config, adapters: ctx.adapters },
    siteId,
    role,
  );
  return ctx.adapters[r.provider].capabilities.webSearch;
}
