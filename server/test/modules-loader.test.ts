import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadModules, ModuleLoadError, validateModules } from "../src/modules/loader.js";

describe("loadModules", () => {
  it("discovers the real modules", async () => {
    const mods = await loadModules();
    const names = mods.map((m) => m.name);
    expect(names).toContain("schedules");
    expect(names).toContain("site");
    expect(new Set(names).size).toBe(names.length);
  });

  describe("with a temporary folder", () => {
    let dir: string;
    beforeAll(async () => {
      dir = await mkdtemp(join(tmpdir(), "scp-mods-"));
    });
    afterAll(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    async function add(folder: string, source: string) {
      await mkdir(join(dir, folder), { recursive: true });
      await writeFile(join(dir, folder, "index.js"), source);
    }

    it("loads in folder order and skips folders without an index", async () => {
      await add("beta", 'export default { name: "beta" };');
      await add("alpha", 'export default { name: "alpha", schedules: [] };');
      await mkdir(join(dir, "empty"), { recursive: true });
      const mods = await loadModules(dir);
      expect(mods.map((m) => m.name)).toEqual(["alpha", "beta"]);
    });

    it("rejects a module whose name differs from its folder", async () => {
      await add("gamma", 'export default { name: "other" };');
      await expect(loadModules(dir)).rejects.toThrow(/must be named "gamma"/);
      await rm(join(dir, "gamma"), { recursive: true });
    });

    it("rejects a folder without a default export", async () => {
      await add("delta", "export const x = 1;");
      await expect(loadModules(dir)).rejects.toThrow(/no default export/);
      await rm(join(dir, "delta"), { recursive: true });
    });
  });
});

describe("validateModules", () => {
  it("rejects duplicate names", () => {
    expect(() => validateModules([{ name: "a" }, { name: "a" }])).toThrow(/Duplicate module name/);
  });

  it("rejects duplicate schedule keys", () => {
    const sched = { key: "k", jobType: "t", intervalSeconds: 3600, enabledByDefault: true };
    expect(() =>
      validateModules([
        { name: "a", schedules: [sched] },
        { name: "b", schedules: [sched] },
      ]),
    ).toThrow(/Duplicate schedule key/);
  });

  it("rejects a bad shape", () => {
    expect(() => validateModules([{ name: "Bad Name" }])).toThrow(ModuleLoadError);
    expect(() => validateModules([{ name: "a", registerRoutes: "nope" }])).toThrow(ModuleLoadError);
    expect(() => validateModules([null])).toThrow(ModuleLoadError);
    expect(() =>
      validateModules([
        {
          name: "a",
          schedules: [{ key: "k", jobType: "t", intervalSeconds: 5, enabledByDefault: true }],
        },
      ]),
    ).toThrow(ModuleLoadError);
  });
});
