import { fork } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Runs a function in its own short-lived process with a memory limit and a deadline. For parsers
 * of uploaded files: a hostile file can only take down that process, never the web server. A
 * process rather than a worker thread, because native code (the SVG renderer) cannot be stopped in
 * a thread, and a thread that runs out of memory can end the whole server.
 */

export type IsolatedLimits = { timeoutMs?: number; memoryMb?: number };

/** The function needed too much time or memory. Callers answer with a readable 4xx error. */
export class IsolatedLimitError extends Error {
  constructor(readonly limit: "time" | "memory") {
    super(`The isolated task went over its ${limit} limit.`);
    this.name = "IsolatedLimitError";
  }
}

/** What the child process sends back. */
export type IsolatedReply = { ok: true; value: unknown } | { ok: false; message: string };

/** From source (dev and tests) the child needs the TypeScript loader; the build runs plain Node. */
const fromSource = import.meta.url.endsWith(".ts");

function start(
  moduleUrl: string,
  exportName: string,
  args: readonly unknown[],
  limits: IsolatedLimits,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const entry = new URL(`./isolated-child.${fromSource ? "ts" : "js"}`, import.meta.url);
    const loader = fromSource
      ? ["--import", pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href]
      : [];
    const child = fork(fileURLToPath(entry), [], {
      execArgv: [`--max-old-space-size=${limits.memoryMb ?? 1024}`, ...loader],
      // No secrets for the child, and no place to write a core dump to.
      env: {},
      cwd: "/",
      serialization: "advanced",
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, limits.timeoutMs ?? 20_000);
    child.once("message", (reply) => {
      const r = reply as IsolatedReply;
      if (r.ok) resolve(r.value);
      else reject(new Error(`Isolated task ${exportName} failed: ${r.message}`));
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    // After a reply these rejections do nothing.
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      if (timedOut) reject(new IsolatedLimitError("time"));
      else if (signal !== null || code === 134) reject(new IsolatedLimitError("memory"));
      else reject(new Error(`Isolated task ${exportName} ended without a result (exit ${code}).`));
    });
    child.send({ moduleUrl, exportName, args }, (err) => {
      if (err) child.kill("SIGKILL");
    });
  });
}

let last: Promise<unknown> = Promise.resolve();

/**
 * Calls `exportName` of the module at `moduleUrl` (usually the caller's own `import.meta.url`).
 * Arguments and the result are copied, so they must be plain data or Buffers. An expected failure
 * should be part of the result; a thrown error becomes a plain `Error`. One task runs at a time.
 */
export function runIsolated<T>(
  moduleUrl: string,
  exportName: string,
  args: readonly unknown[],
  limits: IsolatedLimits = {},
): Promise<T> {
  const run = last.then(() => start(moduleUrl, exportName, args, limits));
  last = run.catch(() => {});
  return run as Promise<T>;
}
