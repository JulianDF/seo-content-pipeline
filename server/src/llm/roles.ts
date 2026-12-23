import type { Effort, ModelRole, Provider } from "@scp/shared";
import { DEFAULT_EFFORT, MODEL_ROLES } from "@scp/shared";
import { and, eq } from "drizzle-orm";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { modelRoles } from "../db/schema.js";
import { resolveKey } from "../settings/credentials.js";
import { DEFAULT_MODELS, PROVIDER_PREFERENCE } from "./defaults.js";
import {
  CapabilityError,
  providerLabel,
  RoleDisabledError,
  RoleNotConfiguredError,
  StoredKeyUnreadableError,
} from "./errors.js";
import { canServe, providersForRole } from "./registry.js";
import type { AdapterMap } from "./types.js";

export type RoleDeps = { db: Db; config: Config; adapters: AdapterMap };

/** Holds a plaintext key. For the provider layer only. */
export type ResolvedRole = {
  provider: Provider;
  model: string;
  key: string;
  source: "settings" | "default";
  /** Thinking effort: the stored value or the role's default. Null for roles that do not think. */
  effort: Effort | null;
};

function effortOf(role: ModelRole, stored: Effort | null | undefined): Effort | null {
  if (DEFAULT_EFFORT[role] === null) return null;
  return stored ?? DEFAULT_EFFORT[role];
}

async function getRow(db: Db, siteId: string, role: ModelRole) {
  const [row] = await db
    .select()
    .from(modelRoles)
    .where(and(eq(modelRoles.siteId, siteId), eq(modelRoles.role, role)))
    .limit(1);
  return row;
}

/**
 * A Settings row wins (switched off -> RoleDisabledError). Without a row, the default model of
 * the first provider that has a key and the capability. Nothing usable -> RoleNotConfiguredError.
 */
export async function resolveRole(
  deps: RoleDeps,
  siteId: string,
  role: ModelRole,
): Promise<ResolvedRole> {
  const row = await getRow(deps.db, siteId, role);
  if (row) {
    if (!row.enabled) throw new RoleDisabledError(role);
    const adapter = deps.adapters[row.provider];
    if (!adapter.implemented || !canServe(adapter, role)) {
      throw new RoleNotConfiguredError(
        role,
        `${providerLabel(row.provider)} cannot serve this role. Choose another provider in Settings.`,
      );
    }
    const key = await resolveKey(deps, siteId, row.provider);
    if (!key) {
      throw new RoleNotConfiguredError(
        role,
        `Add an API key for ${providerLabel(row.provider)} in Settings, or choose another provider.`,
      );
    }
    return {
      provider: row.provider,
      model: row.model,
      key: key.key,
      source: "settings",
      effort: effortOf(role, row.effort),
    };
  }

  const candidates = providersForRole(deps.adapters, role);
  for (const provider of PROVIDER_PREFERENCE) {
    if (!candidates.includes(provider)) continue;
    const model = DEFAULT_MODELS[provider][role];
    if (!model) continue;
    const key = await resolveKey(deps, siteId, provider);
    if (key)
      return { provider, model, key: key.key, source: "default", effort: effortOf(role, null) };
  }
  const names = candidates.map(providerLabel).join(" or ");
  throw new RoleNotConfiguredError(
    role,
    names
      ? `Add an API key for ${names} in Settings, or choose a provider and model for this role.`
      : "No provider in this version supports it.",
  );
}

/** Saves a role row after checking the provider can serve the role. */
export async function setRole(
  deps: RoleDeps,
  siteId: string,
  role: ModelRole,
  value: { provider: Provider; model: string; enabled: boolean; effort?: Effort },
): Promise<void> {
  const adapter = deps.adapters[value.provider];
  if (!adapter.implemented || !canServe(adapter, role)) {
    throw new CapabilityError(value.provider, role);
  }
  const base = DEFAULT_EFFORT[role];
  const { effort: given, ...rest } = value;
  const now = new Date();
  // Roles that do not think ignore effort. An effort that is left out keeps the stored one.
  await deps.db
    .insert(modelRoles)
    .values({
      siteId,
      role,
      ...rest,
      effort: base === null ? null : (given ?? base),
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [modelRoles.siteId, modelRoles.role],
      set: {
        ...rest,
        ...(base !== null && given !== undefined ? { effort: given } : {}),
        updatedAt: now,
      },
    });
}

/** Removes the row so the role returns to its default. */
export async function clearRole(deps: RoleDeps, siteId: string, role: ModelRole): Promise<void> {
  await deps.db
    .delete(modelRoles)
    .where(and(eq(modelRoles.siteId, siteId), eq(modelRoles.role, role)));
}

export type RoleView = {
  role: ModelRole;
  provider: Provider | null;
  model: string | null;
  enabled: boolean;
  /** Thinking effort, or null for roles that do not think. */
  effort: Effort | null;
  source: "settings" | "default" | "none";
  available_providers: Provider[];
  /** Safe text explaining why the role cannot run, or null when it can. */
  problem: string | null;
};

/** Describes every role for Settings. Never includes a key. */
export async function describeRoles(deps: RoleDeps, siteId: string): Promise<RoleView[]> {
  const out: RoleView[] = [];
  for (const role of MODEL_ROLES) {
    const available = providersForRole(deps.adapters, role);
    const row = await getRow(deps.db, siteId, role);
    let problem: string | null = null;
    let resolved: ResolvedRole | null = null;
    try {
      resolved = await resolveRole(deps, siteId, role);
    } catch (err) {
      if (
        err instanceof RoleDisabledError ||
        err instanceof RoleNotConfiguredError ||
        err instanceof StoredKeyUnreadableError
      ) {
        problem = err.message;
      } else {
        throw err;
      }
    }
    if (row) {
      out.push({
        role,
        provider: row.provider,
        model: row.model,
        enabled: row.enabled,
        effort: effortOf(role, row.effort),
        source: "settings",
        available_providers: available,
        problem,
      });
      continue;
    }
    out.push({
      role,
      provider: resolved?.provider ?? null,
      model: resolved?.model ?? null,
      enabled: true,
      effort: effortOf(role, null),
      source: resolved ? "default" : "none",
      available_providers: available,
      problem,
    });
  }
  return out;
}
