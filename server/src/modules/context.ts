import { type Logger, pino } from "pino";
import { getSiteId } from "../auth/site.js";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { enqueue } from "../jobs/queue.js";
import { createLlm } from "../llm/client.js";
import { defaultAdapters } from "../llm/registry.js";
import type { AdapterMap } from "../llm/types.js";
import type { AppContext } from "./types.js";

export type ContextDeps = {
  db: Db;
  config: Config;
  log?: Logger;
  /** Replace the real provider adapters (tests). */
  adapters?: AdapterMap;
};

/** Builds the context handed to modules. One per process. */
export function createAppContext(deps: ContextDeps): AppContext {
  const { db, config } = deps;
  const log = deps.log ?? pino({ level: config.logLevel });
  const adapters = deps.adapters ?? defaultAdapters();
  return {
    adapters,
    db,
    config,
    log,
    getSiteId: () => getSiteId(db),
    llm: ({ siteId, jobId }) =>
      createLlm({
        db,
        config,
        siteId,
        log,
        ...(jobId ? { jobId } : {}),
        adapters,
      }),
    enqueue: (input) => enqueue(db, input),
  };
}
