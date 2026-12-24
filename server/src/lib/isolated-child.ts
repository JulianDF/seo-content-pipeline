import type { IsolatedReply } from "./isolated.js";

/** Entry point of the process that `runIsolated` starts. Handles one task, then ends. */

type Task = { moduleUrl: string; exportName: string; args: unknown[] };

async function run(task: Task): Promise<IsolatedReply> {
  try {
    const mod = (await import(task.moduleUrl)) as Record<string, (...a: unknown[]) => unknown>;
    const fn = mod[task.exportName];
    if (typeof fn !== "function") throw new Error("no such function");
    return { ok: true, value: await fn(...task.args) };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "unknown error" };
  }
}

process.once("message", async (task) => {
  const reply = await run(task as Task);
  process.send?.(reply, () => process.exit(0));
});
