import type { Effort, ModelRole, Provider } from "@scp/shared";
import type { z } from "zod";
import type { LlmError } from "./errors.js";

export type { ModelRole, Provider };

export type ImageMediaType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

/**
 * A text part of a message. `cacheBreakpoint` marks the end of a stable prefix (system prompt and
 * the message parts up to and including this one) that providers with explicit prompt caching may
 * cache; providers that cache automatically or not at all ignore it.
 */
export type TextPart = { type: "text"; text: string; cacheBreakpoint?: boolean };
export type ImagePart = { type: "image"; data: Uint8Array; mediaType: ImageMediaType };
export type MessagePart = TextPart | ImagePart;

export type LlmMessage = {
  role: "user" | "assistant";
  content: string | MessagePart[];
};

/** Token counts. `inputTokens` includes cached input; `cachedInputTokens` is the cached share. */
export type Usage = {
  inputTokens: number | null;
  /** Includes thinking tokens: they are billed as output. */
  outputTokens: number | null;
  cachedInputTokens: number | null;
  /** Input tokens written to the provider's prompt cache, when the provider reports it. */
  cacheWriteTokens?: number | null;
  /** The share of `outputTokens` spent thinking, when the provider reports it. */
  thinkingTokens?: number | null;
  /** Hosted web searches the call ran (billed per search), when the call offered search. */
  searches?: number | null;
  /** The largest input of one request, when the call took several (long prompts can cost more). */
  largestInputTokens?: number;
};

export type StopReason = "end" | "length" | "refusal" | "content_filter" | "other";

export type Capabilities = {
  text: boolean;
  structured: boolean;
  webSearch: boolean;
  vision: boolean;
  embeddings: boolean;
  image: boolean;
};
export type Capability = keyof Capabilities;

export type KeyTestResult = { ok: true } | { ok: false; reason: string };
export type ModelListing = { id: string; name: string };
export type Citation = {
  url: string;
  title: string;
  /** The passage cited from the page, when the provider returns it. */
  snippet?: string;
};

// ---- Requests and results of the provider-neutral client (what callers use) ----

export type GenerateTextRequest = {
  role: ModelRole;
  system?: string;
  messages: LlmMessage[];
  maxOutputTokens?: number;
  signal?: AbortSignal;
  /** Mark the system prompt as cacheable where the provider supports explicit caching. */
  cacheableSystem?: boolean;
};
export type GenerateTextResult = { text: string; stopReason: StopReason; usage: Usage };

/**
 * Hosted web search for a structured call. The model may search up to `maxSearches` times before
 * it answers. When the role's provider has no hosted search, or `maxSearches` is 0, the call runs
 * without search and reports `searchesUsed: 0` and `searchAvailable: false`.
 */
export type WebSearchOption = { maxSearches: number };

export type GenerateObjectRequest<T> = GenerateTextRequest & {
  schema: z.ZodType<T>;
  /** Short identifier for the schema; some providers require a name. Default "output". */
  schemaName?: string;
  webSearch?: WebSearchOption;
};
export type GenerateObjectResult<T> = {
  object: T;
  usage: Usage;
  /** Web searches the provider ran for this call (0 without search). */
  searchesUsed: number;
  /** Whether search was offered to the model in this call. */
  searchAvailable: boolean;
  /** Pages the search returned or the answer cited, when the provider reports them. */
  searchResults: Citation[];
  /** Every page the searches returned to the model (cited or not), when the provider reports them. */
  searchPages: Citation[];
  /** The queries the model searched for, when the provider reports them. */
  searchQueries: string[];
};

export type ResearchRequest = {
  query: string;
  system?: string;
  maxSearches?: number;
  maxOutputTokens?: number;
  signal?: AbortSignal;
};
export type ResearchResult = {
  text: string;
  citations: Citation[];
  usage: Usage;
  /** How the answer ended. The client throws on "length" (cut off) and on refusals. */
  stopReason: StopReason;
};

export type EmbedRequest = { texts: string[]; signal?: AbortSignal };
export type EmbedResult = { vectors: number[][]; model: string; usage: Usage };

export type GenerateImageRequest = { prompt: string; size?: string; signal?: AbortSignal };
export type GenerateImageResult = { bytes: Uint8Array; mediaType: string; model: string };

export type Llm = {
  generateText(req: GenerateTextRequest): Promise<GenerateTextResult>;
  generateObject<T>(req: GenerateObjectRequest<T>): Promise<GenerateObjectResult<T>>;
  research(req: ResearchRequest): Promise<ResearchResult>;
  embed(req: EmbedRequest): Promise<EmbedResult>;
  generateImage(req: GenerateImageRequest): Promise<GenerateImageResult>;
};

// ---- What an adapter receives (role already resolved to a model and key) ----

export type CallContext = {
  key: string;
  model: string;
  /** Thinking effort of the role. Absent for roles that do not think. */
  effort?: Effort;
  signal?: AbortSignal;
  /** Called before a request is sent again whose first sending may have been billed. */
  onLostAttempt?: (error: LlmError) => Promise<void>;
};

export type AdapterTextRequest = {
  system?: string;
  messages: LlmMessage[];
  maxOutputTokens: number;
  cacheableSystem: boolean;
};
export type AdapterTextResult = { text: string; stopReason: StopReason; usage: Usage };

export type AdapterObjectRequest = AdapterTextRequest & {
  schema: z.ZodType<unknown>;
  schemaName: string;
  /** Only set when the adapter has the webSearch capability and maxSearches is above 0. */
  webSearch?: WebSearchOption;
};
/**
 * Raw JSON text as the model produced it. The client parses and validates it. With web search,
 * the adapter reports the searches run and the pages seen.
 */
export type AdapterObjectResult = AdapterTextResult & {
  searchesUsed?: number;
  searchResults?: Citation[];
  searchPages?: Citation[];
  searchQueries?: string[];
};

export type AdapterResearchRequest = {
  query: string;
  system?: string;
  maxSearches: number;
  maxOutputTokens: number;
};

export type AdapterImageResult = {
  bytes: Uint8Array;
  mediaType: string;
  usage: Usage;
};

export type AdapterEmbedResult = { vectors: number[][]; usage: Usage };

export interface ProviderAdapter {
  readonly provider: Provider;
  readonly capabilities: Capabilities;
  /** Whether the adapter is built. Unbuilt adapters show as "coming" in Settings. */
  readonly implemented: boolean;
  /** Largest number of texts sent in one embeddings request. */
  readonly maxEmbedBatch: number;
  generateText(ctx: CallContext, req: AdapterTextRequest): Promise<AdapterTextResult>;
  generateObject(ctx: CallContext, req: AdapterObjectRequest): Promise<AdapterObjectResult>;
  research(ctx: CallContext, req: AdapterResearchRequest): Promise<ResearchResult>;
  embed(ctx: CallContext, texts: string[]): Promise<AdapterEmbedResult>;
  generateImage(
    ctx: CallContext,
    req: { prompt: string; size?: string },
  ): Promise<AdapterImageResult>;
  listModels(key: string, signal?: AbortSignal): Promise<ModelListing[]>;
  testKey(key: string, signal?: AbortSignal): Promise<KeyTestResult>;
}

export type AdapterMap = Record<Provider, ProviderAdapter>;

export const NO_USAGE: Usage = { inputTokens: null, outputTokens: null, cachedInputTokens: null };
