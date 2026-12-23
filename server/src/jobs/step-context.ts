import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The name of the job step running in the current async context, so code deep inside a step
 * (the LLM client's call log) can label its work without the name being passed down.
 */
const storage = new AsyncLocalStorage<string>();

export function runInStep<T>(name: string, fn: () => Promise<T>): Promise<T> {
  return storage.run(name, fn);
}

/** The running job step's name, or null outside a step. */
export function currentStep(): string | null {
  return storage.getStore() ?? null;
}
