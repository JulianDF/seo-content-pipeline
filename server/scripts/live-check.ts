/**
 * Live check of the provider adapters against the real APIs. Not part of the test suite.
 * Run: npx tsx --env-file=.env server/scripts/live-check.ts [--provider anthropic]
 * Needs ANTHROPIC_API_KEY. Spends a few cents. Never prints keys or long model output.
 */
import { deflateSync } from "node:zlib";
import { z } from "zod";
import { DEFAULT_MODELS } from "../src/llm/defaults.js";
import { LlmAbortedError, LlmError } from "../src/llm/errors.js";
import { createAnthropicAdapter } from "../src/llm/providers/anthropic.js";
import type { AdapterObjectRequest, CallContext, Usage } from "../src/llm/types.js";

const args = process.argv.slice(2);
const providerArg = args.includes("--provider")
  ? args[args.indexOf("--provider") + 1]
  : "anthropic";
if (providerArg !== "anthropic") {
  console.log(`SKIP provider ${providerArg}: only anthropic can be live-checked (no other keys).`);
  process.exit(0);
}
const KEY = process.env.ANTHROPIC_API_KEY;
if (!KEY) {
  console.error("ANTHROPIC_API_KEY is not set. Run with --env-file=.env");
  process.exit(2);
}

const adapter = createAnthropicAdapter();
const models = DEFAULT_MODELS.anthropic;
const FAST = models.fast as string;
let failures = 0;
let apiCalls = 0;

const short = (s: string) => s.replace(/\s+/g, " ").slice(0, 120);
const fmtUsage = (u: Usage) =>
  `in=${u.inputTokens} out=${u.outputTokens} cached=${u.cachedInputTokens}`;
const scrub = (s: string) => (KEY ? s.split(KEY).join("[key]") : s);

async function check(name: string, fn: () => Promise<string>): Promise<void> {
  try {
    const note = await fn();
    console.log(`PASS ${name}: ${scrub(short(note))}`);
  } catch (err) {
    failures++;
    const msg = err instanceof LlmError ? `${err.code}: ${err.message}` : String(err);
    console.log(`FAIL ${name}: ${scrub(short(msg))}`);
  }
}
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}
const ctx = (model: string, signal?: AbortSignal): CallContext => ({
  key: KEY as string,
  model,
  ...(signal ? { signal } : {}),
});
const user = (content: string) => [{ role: "user" as const, content }];
const base = (content: string, maxOutputTokens = 60) => ({
  messages: user(content),
  maxOutputTokens,
  cacheableSystem: false,
});

function pngSquare(r: number, g: number, b: number, size = 32): Uint8Array {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const byte of buf) c = (crcTable[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array(size).fill([r, g, b]).flat())]);
  const raw = Buffer.concat(Array(size).fill(row));
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(raw)),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

function longText(): string {
  const lines: string[] = [];
  for (let i = 0; i < 700; i++) {
    lines.push(
      `Rule ${i}: for topic number ${i * 7 + 3}, prefer concrete examples and avoid filler (${i % 13}).`,
    );
  }
  return `Style guide, edition ${Date.now()}.\n${lines.join("\n")}`;
}

async function main() {
  // 1
  await check("1a testKey ok", async () => {
    apiCalls++;
    const r = await adapter.testKey(KEY as string);
    assert(r.ok, `expected ok, got ${JSON.stringify(r)}`);
    return "ok";
  });
  await check("1b testKey wrong key", async () => {
    apiCalls++;
    const r = await adapter.testKey("sk-ant-wrong-key-0000");
    assert(!r.ok, "expected failure");
    assert(!r.reason.includes("sk-ant"), "reason leaks key");
    return r.reason;
  });

  // 2
  let listed: string[] = [];
  await check("2 listModels contains defaults", async () => {
    apiCalls++;
    const list = await adapter.listModels(KEY as string);
    listed = list.map((m) => m.id);
    assert(list.length > 0, "empty list");
    const missing = Object.entries(models).filter(([, id]) => !listed.includes(id as string));
    assert(
      missing.length === 0,
      `missing defaults: ${missing.map(([r, id]) => `${r}=${id}`).join(", ")} (live: ${listed.slice(0, 8).join(",")})`,
    );
    return `${list.length} models`;
  });

  // 3
  await check("3 generateText", async () => {
    apiCalls++;
    const r = await adapter.generateText(ctx(FAST), base("Reply with exactly one word: pong"));
    assert(r.text.length > 0, "empty text");
    assert(r.stopReason === "end", `stopReason ${r.stopReason}`);
    assert(r.usage.inputTokens && r.usage.outputTokens, "usage missing");
    return `"${r.text}" stop=${r.stopReason} ${fmtUsage(r.usage)}`;
  });

  // 4
  await check("4 truncation stop reason", async () => {
    apiCalls++;
    const r = await adapter.generateText(
      ctx(FAST),
      base("Write a 300 word story about a lighthouse.", 5),
    );
    assert(r.stopReason === "length", `stopReason ${r.stopReason}`);
    return `stop=${r.stopReason} ${fmtUsage(r.usage)}`;
  });

  // 5
  const objSchema = z.object({
    title: z.string(),
    author: z.object({ name: z.string(), age: z.number() }),
    tags: z.array(z.string()),
    kind: z.enum(["post", "page"]),
    subtitle: z.string().optional(),
    summary: z.string().nullable(),
  });
  const objReq = (schema: z.ZodType<unknown>, content: string): AdapterObjectRequest => ({
    ...base(content, 400),
    schema,
    schemaName: "output",
  });
  await check("5a generateObject nested/array/enum/optional/nullable", async () => {
    apiCalls++;
    const r = await adapter.generateObject(
      ctx(FAST),
      objReq(objSchema, "Make up a tiny blog post record about tea. Use summary null."),
    );
    const parsed = objSchema.parse(JSON.parse(r.text));
    return `${short(JSON.stringify(parsed))} ${fmtUsage(r.usage)}`;
  });
  const constrained = z.object({
    headline: z.string().min(5).max(60),
    score: z.number().min(1).max(10),
    email: z.string().email(),
    slug: z.string().regex(/^[a-z0-9-]+$/),
    keywords: z.array(z.string()).min(2).max(4),
  });
  await check("5b generateObject with constraints", async () => {
    apiCalls++;
    const r = await adapter.generateObject(
      ctx(FAST),
      objReq(constrained, "Make up a record: headline, score, email, slug, keywords about coffee."),
    );
    const parsed = constrained.parse(JSON.parse(r.text));
    return `${short(JSON.stringify(parsed))} ${fmtUsage(r.usage)}`;
  });
  await check("5c repair turn accepted (local constraint violated first)", async () => {
    const strict = z.object({ word: z.string().min(40) });
    apiCalls++;
    const first = await adapter.generateObject(
      ctx(FAST),
      objReq(strict, "Give the field word as the single word 'hi'."),
    );
    const bad = strict.safeParse(JSON.parse(first.text));
    assert(!bad.success, "model satisfied the local constraint; violation not triggered");
    apiCalls++;
    const second = await adapter.generateObject(ctx(FAST), {
      ...objReq(strict, "x"),
      messages: [
        ...user("Give the field word as the single word 'hi'."),
        { role: "assistant", content: first.text },
        {
          role: "user",
          content: `Your previous reply did not match the required JSON schema:\n- word: ${bad.error.issues[0]?.message}\nReply again with only the corrected JSON.`,
        },
      ],
    });
    const ok = strict.safeParse(JSON.parse(second.text));
    assert(ok.success, "repair answer still invalid");
    return `repair ok ${fmtUsage(second.usage)}`;
  });

  // 6
  await check("6 prompt caching", async () => {
    const system = longText();
    let used = FAST;
    for (const model of [FAST, models.review as string]) {
      used = model;
      const req = { ...base("Say ok.", 10), system, cacheableSystem: true };
      apiCalls++;
      const a = await adapter.generateText(ctx(model), req);
      apiCalls++;
      const b = await adapter.generateText(ctx(model), req);
      if ((b.usage.cachedInputTokens ?? 0) > 0) {
        return `model=${used} first=${fmtUsage(a.usage)} second=${fmtUsage(b.usage)}`;
      }
    }
    throw new Error(`no cached tokens on second call for fast or review model`);
  });

  // 7
  await check("7 research", async () => {
    apiCalls++;
    const r = await adapter.research(ctx(models.research as string), {
      query: "What is the latest stable Node.js release version today? One sentence.",
      maxSearches: 2,
      maxOutputTokens: 1500,
    });
    assert(r.text.length > 0, "empty text");
    assert(r.citations.length > 0, "no citations");
    const c = r.citations[0];
    assert(c?.url && c.title, "citation missing url/title");
    return `stop=${r.stopReason} cites=${r.citations.length} ${c.url} ${fmtUsage(r.usage)} text="${r.text}"`;
  });

  // 8
  await check("8 vision", async () => {
    apiCalls++;
    const r = await adapter.generateText(ctx(models.vision as string), {
      messages: [
        {
          role: "user",
          content: [
            { type: "image", data: pngSquare(255, 0, 0), mediaType: "image/png" },
            { type: "text", text: "What single colour is this image? One word." },
          ],
        },
      ],
      maxOutputTokens: 400,
      cacheableSystem: false,
    });
    assert(/red/i.test(r.text), `answer: ${r.text}`);
    return `"${r.text}" ${fmtUsage(r.usage)}`;
  });

  // 9
  await check("9 abort", async () => {
    const ac = new AbortController();
    const p = adapter.generateText(
      ctx(FAST, ac.signal),
      base("Write a long essay about the sea.", 500),
    );
    apiCalls++;
    ac.abort();
    try {
      await p;
    } catch (err) {
      assert(err instanceof LlmAbortedError, `got ${err instanceof Error ? err.name : typeof err}`);
      return "LlmAbortedError";
    }
    throw new Error("call resolved despite abort");
  });

  // 10
  for (const role of ["writing", "review", "research", "vision"] as const) {
    await check(`10 default model ${role}`, async () => {
      const model = models[role] as string;
      apiCalls++;
      const r = await adapter.generateText(ctx(model), base("Say ok.", 300));
      return `${model} stop=${r.stopReason} ${fmtUsage(r.usage)}`;
    });
  }

  console.log(`\nDone. API calls (approx): ${apiCalls}. Failures: ${failures}.`);
  process.exit(failures ? 1 : 0);
}
main();
