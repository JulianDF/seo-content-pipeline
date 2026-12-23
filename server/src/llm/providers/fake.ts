import type { Provider } from "@scp/shared";
import type {
  AdapterEmbedResult,
  AdapterImageResult,
  AdapterObjectRequest,
  AdapterResearchRequest,
  AdapterTextRequest,
  AdapterTextResult,
  CallContext,
  Capabilities,
  Citation,
  KeyTestResult,
  ModelListing,
  ProviderAdapter,
  ResearchResult,
  Usage,
} from "../types.js";

/**
 * Deterministic adapter for tests. It is never registered by default and cannot be chosen
 * through the API; tests inject it in place of a real provider.
 */
export type FakeRequest =
  | { op: "text"; ctx: CallContext; req: AdapterTextRequest }
  | { op: "object"; ctx: CallContext; req: AdapterObjectRequest }
  | { op: "research"; ctx: CallContext; req: AdapterResearchRequest }
  | { op: "embed"; ctx: CallContext; texts: string[] }
  | { op: "image"; ctx: CallContext; req: { prompt: string; size?: string } };

/**
 * A canned reply. `error` makes the call throw it. A text reply may carry `searchesUsed` and
 * `searchResults`, which a structured call with web search reports.
 */
export type FakeReply =
  | { error: Error }
  | (Partial<AdapterTextResult> & {
      searchesUsed?: number;
      searchResults?: Citation[];
      searchPages?: Citation[];
      searchQueries?: string[];
    })
  | { research: Partial<ResearchResult> }
  | { vectors: number[][]; usage?: Usage }
  | { image: AdapterImageResult };

export type FakeResponder = (request: FakeRequest) => FakeReply | Promise<FakeReply>;

export type FakeAdapter = ProviderAdapter & {
  readonly requests: FakeRequest[];
  /** Queue replies, consumed in order. When the queue is empty the responder is used. */
  enqueue(...replies: FakeReply[]): void;
  setResponder(fn: FakeResponder): void;
  setKeyTest(result: KeyTestResult): void;
  setModels(models: ModelListing[]): void;
};

const FAKE_USAGE: Usage = { inputTokens: 10, outputTokens: 5, cachedInputTokens: 0 };

export function createFakeAdapter(
  opts: { provider?: Provider; capabilities?: Partial<Capabilities>; maxEmbedBatch?: number } = {},
): FakeAdapter {
  const requests: FakeRequest[] = [];
  const queue: FakeReply[] = [];
  let responder: FakeResponder = defaultResponder;
  let keyTest: KeyTestResult = { ok: true };
  let models: ModelListing[] = [{ id: "fake-model", name: "Fake model" }];

  async function reply(request: FakeRequest): Promise<FakeReply> {
    requests.push(request);
    const r = queue.length > 0 ? (queue.shift() as FakeReply) : await responder(request);
    if ("error" in r) throw r.error;
    return r;
  }

  function asText(r: FakeReply): AdapterTextResult {
    const t = r as Partial<AdapterTextResult>;
    return { text: t.text ?? "", stopReason: t.stopReason ?? "end", usage: t.usage ?? FAKE_USAGE };
  }

  return {
    provider: opts.provider ?? "anthropic",
    implemented: true,
    maxEmbedBatch: opts.maxEmbedBatch ?? 100,
    capabilities: {
      text: true,
      structured: true,
      webSearch: true,
      vision: true,
      embeddings: true,
      image: true,
      ...opts.capabilities,
    },
    requests,
    enqueue: (...replies) => {
      queue.push(...replies);
    },
    setResponder: (fn) => {
      responder = fn;
    },
    setKeyTest: (r) => {
      keyTest = r;
    },
    setModels: (m) => {
      models = m;
    },

    async generateText(ctx, req) {
      return asText(await reply({ op: "text", ctx, req }));
    },
    async generateObject(ctx, req) {
      const r = await reply({ op: "object", ctx, req });
      const extra = r as {
        searchesUsed?: number;
        searchResults?: Citation[];
        searchPages?: Citation[];
        searchQueries?: string[];
      };
      return {
        ...asText(r),
        ...(req.webSearch ? { searchesUsed: extra.searchesUsed ?? 0 } : {}),
        ...(req.webSearch && extra.searchResults ? { searchResults: extra.searchResults } : {}),
        ...(req.webSearch && extra.searchPages ? { searchPages: extra.searchPages } : {}),
        ...(req.webSearch && extra.searchQueries ? { searchQueries: extra.searchQueries } : {}),
      };
    },
    async research(ctx, req) {
      const r = (await reply({ op: "research", ctx, req })) as {
        research?: Partial<ResearchResult>;
      };
      const res = r.research ?? {};
      return {
        text: res.text ?? "",
        citations: res.citations ?? [],
        usage: res.usage ?? FAKE_USAGE,
        stopReason: res.stopReason ?? "end",
      };
    },
    async embed(ctx, texts): Promise<AdapterEmbedResult> {
      const r = (await reply({ op: "embed", ctx, texts })) as {
        vectors?: number[][];
        usage?: Usage;
      };
      return { vectors: r.vectors ?? [], usage: r.usage ?? FAKE_USAGE };
    },
    async generateImage(ctx, req) {
      const r = (await reply({ op: "image", ctx, req })) as { image?: AdapterImageResult };
      if (!r.image) throw new Error("fake adapter: no image reply queued");
      return r.image;
    },
    async listModels() {
      return models;
    },
    async testKey() {
      return keyTest;
    },
  };
}

/** Default replies: echo-ish text, one vector per text, a 1-byte PNG. */
function defaultResponder(request: FakeRequest): FakeReply {
  switch (request.op) {
    case "text":
    case "object":
      return { text: "ok" };
    case "research":
      return { research: { text: "ok", citations: [] } };
    case "embed":
      return { vectors: request.texts.map((t) => [t.length, 1]) };
    case "image":
      return {
        image: { bytes: new Uint8Array([137]), mediaType: "image/png", usage: FAKE_USAGE },
      };
  }
}
