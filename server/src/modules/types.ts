import type { FastifyInstance } from "fastify";
import type { Logger } from "pino";
import type { Guards } from "../auth/guards.js";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import type { EnqueueInput, JobRow } from "../jobs/queue.js";
import type { AdapterMap, Llm } from "../llm/types.js";

/** `enqueue` from jobs/queue.ts with the database already bound. */
export type BoundEnqueue = (input: EnqueueInput) => Promise<JobRow>;

/** What every module receives, in the web process and in the worker. */
export type AppContext = {
  db: Db;
  config: Config;
  log: Logger;
  getSiteId: () => Promise<string>;
  /** A provider-neutral LLM client for one site. Pass `jobId` inside a job handler. */
  llm: (opts: { siteId: string; jobId?: string }) => Llm;
  enqueue: BoundEnqueue;
  /** The provider adapters in use (fakes in tests). Use `llm` to call models; use this to inspect setup. */
  adapters: AdapterMap;
};

export type RouteContext = AppContext & { guards: Guards };

export type ScheduleDefinition = {
  /** Unique per site, for example "playbook.research". */
  key: string;
  jobType: string;
  payload?: Record<string, unknown>;
  /** At least 60. Users can change the interval in the UI (minimum 3600). */
  intervalSeconds: number;
  enabledByDefault: boolean;
  /** Time limit of the queued job. Defaults to the queue's default. */
  timeoutSeconds?: number;
};

export type AppModule = {
  /** Lowercase letters, digits and dashes. Unique across modules. */
  name: string;
  /** Called by the web process at start. Register routes on `app`. */
  registerRoutes?: (app: FastifyInstance, ctx: RouteContext) => void | Promise<void>;
  /** Called by the worker process at start. Call `registerHandler(...)` from jobs/runner.ts. */
  registerJobs?: (ctx: AppContext) => void;
  /** Recurring jobs. Created for the site at worker start. Users may edit interval and enabled. */
  schedules?: ScheduleDefinition[];
};
