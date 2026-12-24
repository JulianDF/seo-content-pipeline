import type { ModelRole, Provider } from "@scp/shared";
import type { Usage } from "./types.js";

/**
 * Base class for every error the LLM layer throws. `message` is always safe to show a user:
 * it never contains an API key, a prompt or a provider response body.
 */
export class LlmError extends Error {
  /** What the failed call used, when the provider may have billed it. */
  usage?: Usage;
  /** True when `usage` holds an estimate: the provider's own count never arrived. */
  usageEstimated?: boolean;
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ProviderAuthError extends LlmError {
  constructor(public readonly provider: Provider) {
    super(
      "provider_auth",
      `${providerLabel(provider)} rejected the API key. Check it in Settings.`,
    );
  }
}

export class ProviderRateLimitError extends LlmError {
  constructor(public readonly provider: Provider) {
    super(
      "provider_rate_limit",
      `${providerLabel(provider)} is rate limiting requests or the account has no quota left. Try again later.`,
    );
  }
}

export class ProviderUnavailableError extends LlmError {
  constructor(
    public readonly provider: Provider,
    detail: "timeout" | "connection" | "server",
  ) {
    const why =
      detail === "timeout"
        ? "did not answer in time"
        : detail === "connection"
          ? "could not be reached"
          : "reported a server error";
    super("provider_unavailable", `${providerLabel(provider)} ${why}. Try again later.`);
  }
}

export class ProviderRequestError extends LlmError {
  constructor(
    public readonly provider: Provider,
    public readonly status: number | undefined,
  ) {
    super(
      "provider_request",
      `${providerLabel(provider)} rejected the request${status ? ` (HTTP ${status})` : ""}. Check the model selected in Settings.`,
    );
  }
}

/**
 * A monthly limit is reached: the money limit or the token limit. Retrying cannot help, so the
 * job runner treats it as permanent.
 */
export class UsageLimitError extends LlmError {
  readonly retryable = false;
  constructor(
    public readonly limit: number,
    public readonly kind: "usd" | "tokens" = "usd",
  ) {
    super(
      "usage_limit",
      kind === "usd"
        ? `The monthly spending limit of $${limit.toFixed(2)} has been reached. Raise it in Settings or wait until next month. Calls with unknown price are not counted.`
        : `The monthly token limit of ${limit.toLocaleString("en-US")} tokens has been reached. Raise it in Settings or wait until next month.`,
    );
  }

  /** Kept for callers written before the token limit existed. */
  get limitUsd(): number {
    return this.limit;
  }
}

export class LlmAbortedError extends LlmError {
  constructor() {
    super("aborted", "The request was cancelled.");
  }
}

export class InvalidOutputError extends LlmError {
  constructor(public readonly issues: string[]) {
    super("invalid_output", "The model returned output that did not match the expected format.");
  }
}

export class TruncatedOutputError extends LlmError {
  constructor() {
    super(
      "truncated_output",
      "The model's output was cut off by the output token limit. Raise the limit or shorten the task.",
    );
  }
}

export class ModelRefusalError extends LlmError {
  constructor() {
    super("refusal", "The model declined to answer this request.");
  }
}

export class RoleDisabledError extends LlmError {
  constructor(public readonly role: ModelRole) {
    super("role_disabled", `The "${role}" model role is switched off in Settings.`);
  }
}

export class RoleNotConfiguredError extends LlmError {
  constructor(
    public readonly role: ModelRole,
    hint: string,
  ) {
    super("role_not_configured", `No model is available for the "${role}" role. ${hint}`);
  }
}

export class StoredKeyUnreadableError extends LlmError {
  constructor(public readonly provider: Provider) {
    super(
      "stored_key_unreadable",
      `The stored key for ${providerLabel(provider)} cannot be read. Enter it again in Settings.`,
    );
  }
}

export class CapabilityError extends LlmError {
  constructor(provider: Provider, role: ModelRole) {
    super(
      "capability_missing",
      `${providerLabel(provider)} cannot serve the "${role}" role in this version.`,
    );
  }
}

export class NotImplementedError extends LlmError {
  constructor(message: string) {
    super("not_implemented", message);
  }
}

const LABELS: Record<Provider, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
};

export function providerLabel(provider: Provider): string {
  return LABELS[provider];
}
