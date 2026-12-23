import type { ModelRole, Provider } from "@scp/shared";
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
/** Per-request timeout for provider calls. */
export const REQUEST_TIMEOUT_MS = 10 * 60 * 1000;
/** Retries handled by the SDKs for 429 and 5xx. */
export const SDK_MAX_RETRIES = 2;
