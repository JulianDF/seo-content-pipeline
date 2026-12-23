import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import type { AppModule } from "./types.js";

const here = dirname(fileURLToPath(import.meta.url));

const nameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]*$/, "must be lowercase letters, digits and dashes");
const scheduleSchema = z.object({
  key: z.string().min(1).max(100),
  jobType: z.string().min(1).max(100),
  payload: z.record(z.string(), z.unknown()).optional(),
  intervalSeconds: z.number().int().min(60),
  enabledByDefault: z.boolean(),
});
const fn = z.custom<(...args: never[]) => unknown>((v) => typeof v === "function", {
  message: "must be a function",
});
const moduleSchema = z.object({
  name: nameSchema,
  registerRoutes: fn.optional(),
  registerJobs: fn.optional(),
  schedules: z.array(scheduleSchema).optional(),
});

export class ModuleLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModuleLoadError";
  }
}

/** Checks the shape of modules and rejects duplicate module names and duplicate schedule keys. */
export function validateModules(mods: readonly unknown[], origin = "module"): AppModule[] {
  const names = new Set<string>();
  const scheduleKeys = new Set<string>();
  const out: AppModule[] = [];
  mods.forEach((m, i) => {
    const parsed = moduleSchema.safeParse(m);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue ? `${issue.path.join(".") || "module"}: ${issue.message}` : "invalid";
      throw new ModuleLoadError(`Invalid module (${origin} ${i}): ${where}`);
    }
    const mod = m as AppModule;
    if (names.has(mod.name)) throw new ModuleLoadError(`Duplicate module name "${mod.name}"`);
    names.add(mod.name);
    for (const s of mod.schedules ?? []) {
      if (scheduleKeys.has(s.key)) {
        throw new ModuleLoadError(`Duplicate schedule key "${s.key}" in module "${mod.name}"`);
      }
      scheduleKeys.add(s.key);
    }
    out.push(mod);
  });
  return out;
}

function entryFile(dir: string): string | null {
  // Compiled output has index.js. Source under tsx or vitest has index.ts.
  for (const name of ["index.js", "index.ts"]) {
    const file = join(dir, name);
    if (existsSync(file)) return file;
  }
  return null;
}

/**
 * Imports `modules/<folder>/index.{js,ts}` for every folder, in folder-name order, and returns
 * the validated default exports. Works under tsx, vitest and the compiled dist folder.
 */
export async function loadModules(dir: string = here): Promise<AppModule[]> {
  const folders = readdirSync(dir)
    .filter((f) => statSync(join(dir, f)).isDirectory())
    .sort();
  const loaded: unknown[] = [];
  for (const folder of folders) {
    const file = entryFile(join(dir, folder));
    if (!file) continue;
    const imported = (await import(pathToFileURL(file).href)) as { default?: unknown };
    if (imported.default === undefined) {
      throw new ModuleLoadError(`Module folder "${folder}" has no default export`);
    }
    const mod = imported.default as { name?: unknown };
    if (mod && typeof mod === "object" && mod.name !== folder) {
      throw new ModuleLoadError(`Module in folder "${folder}" must be named "${folder}"`);
    }
    loaded.push(imported.default);
  }
  return validateModules(loaded, "folder");
}
