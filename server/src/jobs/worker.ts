import type { Logger } from "pino";
import type { Db } from "../db/client.js";
import { claimNext, HEARTBEAT_INTERVAL_MS, sweepStale } from "./queue.js";
import { registeredTypes, runJob } from "./runner.js";

export type WorkerOptions = {
  db: Db;
  /** Identifies this process in logs. Each claimed job gets its own lock id derived from it. */
  workerId: string;
  concurrency: number;
  pollMs: number;
  log: Logger;
  heartbeatIntervalMs?: number;
  sweepIntervalMs?: number;
  /** How long stop() lets running jobs finish before aborting them. */
  shutdownGraceMs?: number;
  /** How long an aborted handler gets to return before it is abandoned. */
  abortGraceMs?: number;
};

export type Worker = {
  /** Sweeps stale jobs, then starts claiming in the background. */
  start(): Promise<void>;
  /** Stops claiming, lets running jobs finish up to the grace period, releases the rest. */
  stop(): Promise<void>;
  /** Number of jobs currently running in this worker. */
  readonly running: number;
};

export function createWorker(opts: WorkerOptions): Worker {
  const { db, workerId, concurrency, pollMs } = opts;
  const heartbeatIntervalMs = opts.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
  const sweepIntervalMs = opts.sweepIntervalMs ?? 60_000;
  const shutdownGraceMs = opts.shutdownGraceMs ?? 25_000;
  const log = opts.log.child({ workerId });

  const inflight = new Set<Promise<unknown>>();
  const shutdown = new AbortController();
  let stopping = false;
  let loop: Promise<void> | null = null;
  let sweepTimer: NodeJS.Timeout | undefined;
  let wake: (() => void) | null = null;
  let claimCounter = 0;

  const sweep = async () => {
    try {
      const swept = await sweepStale(db, new Date(), { heartbeatIntervalMs });
      for (const job of swept) log.warn({ jobId: job.id, status: job.status }, "swept stale job");
    } catch (err) {
      log.error({ err }, "stale job sweep failed");
    }
  };

  const idle = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        wake = null;
        resolve();
      }
      wake = done;
    });

  const launch = (job: Parameters<typeof runJob>[1], lockId: string) => {
    const p = runJob(
      {
        db,
        log,
        lockId,
        heartbeatIntervalMs,
        abortGraceMs: opts.abortGraceMs,
        shutdownSignal: shutdown.signal,
      },
      job,
    )
      .catch((err: unknown) => log.error({ err, jobId: job.id }, "job runner crashed"))
      .finally(() => {
        inflight.delete(p);
        wake?.();
      });
    inflight.add(p);
  };

  const run = async () => {
    while (!stopping) {
      let claimedAny = false;
      try {
        while (!stopping && inflight.size < concurrency) {
          claimCounter += 1;
          const lockId = `${workerId}#${claimCounter}`;
          // Only types with a registered handler. With none registered, claimNext claims nothing.
          const job = await claimNext(db, lockId, registeredTypes());
          if (!job) break;
          claimedAny = true;
          log.info({ jobId: job.id, jobType: job.type, attempt: job.attempts }, "job claimed");
          launch(job, lockId);
        }
      } catch (err) {
        log.error({ err }, "claiming jobs failed");
      }
      if (stopping) break;
      if (!claimedAny || inflight.size >= concurrency) await idle(pollMs);
    }
  };

  return {
    get running() {
      return inflight.size;
    },
    async start() {
      if (loop) throw new Error("worker already started");
      if (registeredTypes().length === 0) {
        log.warn("no job handlers are registered, so this worker will not claim any jobs");
      }
      await sweep();
      sweepTimer = setInterval(() => void sweep(), sweepIntervalMs);
      loop = run();
      log.info({ concurrency, pollMs }, "worker started");
    },
    async stop() {
      if (stopping) return;
      stopping = true;
      wake?.();
      clearInterval(sweepTimer);
      await loop;
      if (inflight.size > 0) {
        log.info({ running: inflight.size }, "waiting for running jobs to finish");
        let graceTimer: NodeJS.Timeout | undefined;
        const timedOut = new Promise<"timeout">((resolve) => {
          graceTimer = setTimeout(() => resolve("timeout"), shutdownGraceMs);
        });
        const outcome = await Promise.race([Promise.allSettled([...inflight]), timedOut]);
        clearTimeout(graceTimer);
        if (outcome === "timeout") {
          log.warn({ running: inflight.size }, "grace period over, aborting running jobs");
          shutdown.abort();
          await Promise.allSettled([...inflight]);
        }
      }
      log.info("worker stopped");
    },
  };
}
