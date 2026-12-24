import { ANSWER_DEADLINE_MS, MAX_RESENDS } from "../defaults.js";
import { LlmAbortedError, type LlmError } from "../errors.js";
import type { CallContext, Usage } from "../types.js";

/**
 * Sends provider requests, again after a temporary failure, and keeps the spending record honest:
 * a request that may have been billed although no answer arrived carries an estimate of what it
 * used. The SDKs' own retries are off because they are silent, so a request billed twice would be
 * recorded once.
 */

export type Failure = {
  error: LlmError;
  /** The request reached the provider and may have been billed. */
  maybeBilled: boolean;
  /** Sending it again may help. */
  resend: boolean;
  /** The wait the provider asked for. */
  retryAfterMs?: number;
};

const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 8_000;
const MAX_RETRY_AFTER_MS = 60_000;

/** Error codes of a connection that was never made: nothing was sent, so nothing was billed. */
const NEVER_SENT = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
]);

export function neverSent(err: unknown): boolean {
  let e: unknown = err;
  for (let depth = 0; depth < 5 && e instanceof Error; depth++) {
    const { code } = e as { code?: unknown };
    if (typeof code === "string" && NEVER_SENT.has(code)) return true;
    e = e.cause;
  }
  return false;
}

/**
 * How an HTTP error answer is treated. 4xx answers and "overloaded" (503, 529) are refusals and
 * not billed; any other 5xx can come after the model has worked.
 */
export function httpFailure(
  error: LlmError,
  status: number,
  headers: Headers | undefined,
): Failure {
  const asked = headers?.get("x-should-retry");
  const temporary = status === 408 || status === 409 || status === 429 || status >= 500;
  const seconds = Number(headers?.get("retry-after") ?? Number.NaN);
  const wait = seconds * 1000;
  return {
    error,
    maybeBilled: status >= 500 && status !== 503 && status !== 529,
    resend: asked === "true" || (asked !== "false" && temporary),
    ...(wait > 0 && wait <= MAX_RETRY_AFTER_MS ? { retryAfterMs: wait } : {}),
  };
}

export async function sendRequest<T>(
  ctx: CallContext,
  opts: {
    send: () => Promise<T>;
    classify: (err: unknown) => Failure;
    /** What the request may have used at most. */
    estimate: () => Usage;
    maxResends?: number;
    /** Shorter in tests. */
    baseDelayMs?: number;
  },
): Promise<T> {
  const maxResends = opts.maxResends ?? MAX_RESENDS;
  for (let attempt = 0; ; attempt++) {
    try {
      return await opts.send();
    } catch (err) {
      const failure = opts.classify(err);
      const { error } = failure;
      if (failure.maybeBilled && !error.usage) {
        error.usage = opts.estimate();
        error.usageEstimated = true;
      }
      if (!failure.resend || attempt >= maxResends || ctx.signal?.aborted) throw error;
      if (error.usage) await ctx.onLostAttempt?.(error);
      const backoff = Math.min((opts.baseDelayMs ?? BASE_DELAY_MS) * 2 ** attempt, MAX_DELAY_MS);
      await wait(failure.retryAfterMs ?? backoff * (1 - Math.random() * 0.25), ctx.signal);
    }
  }
}

function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new LlmAbortedError());
    const onAbort = () => {
      clearTimeout(timer);
      reject(new LlmAbortedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Runs a streamed call with an overall deadline. The SDK timeouts end with the first byte. */
export async function withDeadline<T>(
  signal: AbortSignal | undefined,
  timeoutError: () => Error,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const deadline = AbortSignal.timeout(ANSWER_DEADLINE_MS);
  try {
    return await fn(signal ? AbortSignal.any([signal, deadline]) : deadline);
  } catch (err) {
    if (deadline.aborted && !signal?.aborted) throw timeoutError();
    throw err;
  }
}

// ---- Estimates ----

/** Higher than a picture costs at the sizes the app sends. */
const TOKENS_PER_IMAGE = 5_000;
/** Search results the model reads are input tokens too. */
const TOKENS_PER_SEARCH = 10_000;

/** The most a request may have used: a long count of its text, and its whole output limit. */
export function estimateUsage(body: unknown, maxOutputTokens: number, searches = 0): Usage {
  let images = 0;
  const text = JSON.stringify(body, (key, value: unknown) => {
    if ((key !== "data" && key !== "image_url") || typeof value !== "string") return value;
    images++;
    return "";
  });
  return {
    inputTokens:
      Math.ceil(Buffer.byteLength(text, "utf8") / 3) +
      images * TOKENS_PER_IMAGE +
      searches * TOKENS_PER_SEARCH,
    outputTokens: maxOutputTokens,
    cachedInputTokens: 0,
    ...(searches > 0 ? { searches } : {}),
  };
}

/** The output of one generated image, above the largest size the providers list. */
export const IMAGE_OUTPUT_TOKENS = 12_000;

/** An error thrown after an answer arrived, with what that answer used. */
export function withUsage<E extends LlmError>(error: E, usage: Usage): E {
  if (usage.inputTokens !== null || usage.outputTokens !== null) error.usage = usage;
  return error;
}
