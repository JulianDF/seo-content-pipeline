import { PermanentJobError } from "../../jobs/runner.js";
import {
  CapabilityError,
  LlmError,
  ModelRefusalError,
  NotImplementedError,
  ProviderAuthError,
  ProviderRequestError,
  RoleDisabledError,
  RoleNotConfiguredError,
  StoredKeyUnreadableError,
  TruncatedOutputError,
  UsageLimitError,
} from "../../llm/errors.js";

const PERMANENT_LLM_ERRORS = [
  ProviderAuthError,
  ProviderRequestError,
  RoleDisabledError,
  RoleNotConfiguredError,
  StoredKeyUnreadableError,
  CapabilityError,
  ModelRefusalError,
  NotImplementedError,
  UsageLimitError,
];

/** Setup problems and refusals cannot be fixed by a retry, so they end the job at once. */
export function permanentIfFatal(err: unknown): unknown {
  if (err instanceof LlmError && PERMANENT_LLM_ERRORS.some((c) => err instanceof c)) {
    return new PermanentJobError(err.message, err.code);
  }
  return err;
}

/**
 * One model call, asked once more with twice the room when its answer was cut off. A second
 * cut-off is permanent: the same call would be cut off, and paid for, again.
 */
export async function withMoreRoom<T>(
  maxOutputTokens: number,
  call: (maxOutputTokens: number) => Promise<T>,
): Promise<T> {
  for (const tokens of [maxOutputTokens, maxOutputTokens * 2]) {
    try {
      return await call(tokens);
    } catch (err) {
      if (!(err instanceof TruncatedOutputError)) throw err;
    }
  }
  throw new PermanentJobError(
    "The model's answer was cut off by its output limit twice. Choose a model with a larger output limit.",
    "output_truncated",
  );
}
