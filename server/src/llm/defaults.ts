import type { Effort, ModelRole, Provider } from "@scp/shared";
import type { Capability } from "./types.js";

/**
 * The only file that names model ids. These are defaults for a role when Settings has no
 * row for it. Every one can be changed in Settings.
 *
 * Anthropic ids come from Anthropic's current model list. OpenAI ids are only those
 * confirmed from the installed SDK's model-name types and doc comments; OpenAI text
 * roles have no default, so the user picks a model from the live list.
 */
export const DEFAULT_MODELS: Record<Provider, Partial<Record<ModelRole, string>>> = {
  anthropic: {
    writing: "claude-opus-5-5",
    review: "claude-sonnet-5-5",
    // One call that checks, judges and edits the whole draft, so it needs a strong model.
    editor: "claude-opus-5-6",
    fast: "claude-haiku-5-5",
    research: "claude-sonnet-5-5",
    vision: "claude-sonnet-5-5",
  },
  openai: {
    embeddings: "text-embedding-3-small",
    image: "gpt-image-2.6-flare",
  },
  // Google serves image generation only. No default model is set: the id of the current image
  // model could not be confirmed against a documented generateContent call, so the user picks
  // one from the live model list in Settings.
  google: {},
};

/** Order in which providers are tried for a role that has no Settings row. */
export const PROVIDER_PREFERENCE: readonly Provider[] = ["anthropic", "openai", "google"];

/** Capabilities a provider needs to serve each role. */
export const ROLE_CAPABILITIES: Record<ModelRole, readonly Capability[]> = {
  writing: ["text", "structured"],
  review: ["text", "structured"],
  editor: ["text", "structured"],
  fast: ["text", "structured"],
  research: ["text", "structured"],
  vision: ["vision", "text"],
  embeddings: ["embeddings"],
  image: ["image"],
};

/** Default output token cap for text calls when the caller gives none. */
export const DEFAULT_MAX_OUTPUT_TOKENS = 16000;
/** Default number of web searches per research call. */
export const DEFAULT_MAX_SEARCHES = 5;
/** How long a provider may take to start answering. */
export const REQUEST_TIMEOUT_MS = 10 * 60 * 1000;
/** How long one streamed answer may take in all. */
export const ANSWER_DEADLINE_MS = 30 * 60 * 1000;
/** How often a request is sent again after a temporary failure. */
export const MAX_RESENDS = 2;

/**
 * Callers give `maxOutputTokens` as a budget for the visible answer. Models that think count the
 * thinking in the same limit, so a budget sized for the text alone stops before the answer is
 * complete (seen live: an 800-word draft cut off at 4,000 and again at 8,000 tokens). The
 * adapters add this allowance, by the role's effort. It is a ceiling, not a thinking budget: the
 * model may use less.
 */
export const THINKING_HEADROOM_TOKENS: Record<Effort, number> = {
  low: 4_000,
  medium: 8_000,
  high: 16_000,
};
/** Upper bound for the output limit after the allowance, within the limit of current models. */
export const MAX_TOKENS_CEILING = 64_000;

/** The output limit of a request whose visible answer may use `answerTokens`. */
export function maxTokensFor(answerTokens: number, effort: Effort = "medium"): number {
  return Math.min(
    answerTokens + THINKING_HEADROOM_TOKENS[effort],
    Math.max(answerTokens, MAX_TOKENS_CEILING),
  );
}

/**
 * Price rules a provider publishes on top of its prices per token, which a person enters in
 * Settings. Only Anthropic reports cache writes; it charges them at 1.25 times the input price.
 */
export const CACHE_WRITE_FACTOR = 1.25;
/** Models whose requests cost more above a prompt size: every token of the request, by `factor`. */
export const LONG_PROMPT_PRICES: readonly {
  model: string;
  aboveInputTokens: number;
  factor: number;
}[] = [{ model: "claude-haiku-5-5", aboveInputTokens: 100_000, factor: 5 }];
