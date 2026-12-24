import { z } from "zod";

const emptyToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const optionalString = z.preprocess(emptyToUndefined, z.string().optional());

const envSchema = z.object({
  DATABASE_URL: z.string({ error: "is required" }).min(1, "is required"),
  APP_SECRET: z.string({ error: "is required" }).min(32, "must be at least 32 characters"),
  ADMIN_PASSWORD: z
    .string({ error: "is required" })
    .min(12, "must be at least 12 characters")
    .refine((v) => !["admin", "password"].includes(v.toLowerCase()), {
      message: "must not be a common default value",
    }),
  ADMIN_USERNAME: z.preprocess(emptyToUndefined, z.string().min(1).default("admin")),
  APP_PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(65535).default(3000)),
  APP_BASE_URL: z.preprocess(
    emptyToUndefined,
    z
      .url({ protocol: /^https?$/, error: "must be a full http or https address" })
      .default("http://localhost:3000"),
  ),
  MEDIA_DIR: z.preprocess(emptyToUndefined, z.string().default("/data/media")),
  NODE_ENV: z.preprocess(
    emptyToUndefined,
    z.enum(["development", "production", "test"]).default("production"),
  ),
  LOG_LEVEL: z.preprocess(
    emptyToUndefined,
    z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  ),
  WORKER_CONCURRENCY: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(16).default(2),
  ),
  WORKER_POLL_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(50).default(1000)),
  TRUST_PROXY: z.preprocess(emptyToUndefined, z.string().optional()),
  ANTHROPIC_API_KEY: optionalString,
  OPENAI_API_KEY: optionalString,
  GOOGLE_API_KEY: optionalString,
});

export type Config = {
  databaseUrl: string;
  appSecret: string;
  adminUsername: string;
  adminPassword: string;
  port: number;
  baseUrl: string;
  mediaDir: string;
  nodeEnv: "development" | "production" | "test";
  logLevel: string;
  workerConcurrency: number;
  workerPollMs: number;
  /** Fastify `trustProxy` value: false (do not trust), a hop count, or a list of IPs/CIDRs. */
  trustProxy: boolean | number | string[];
  providerKeys: { anthropic?: string; openai?: string; google?: string };
};

export class ConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid configuration:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "ConfigError";
  }
}

/** Empty or "none": do not trust. Integer: number of proxy hops. Otherwise a comma-separated IP/CIDR list. */
function parseTrustProxy(raw: string | undefined): boolean | number | string[] {
  const v = raw?.trim();
  if (!v || v.toLowerCase() === "none") return false;
  if (/^\d+$/.test(v)) {
    const hops = Number(v);
    return hops === 0 ? false : hops;
  }
  const list = v.split(",").map((x) => x.trim());
  const cidr = /^(?:[0-9a-fA-F:.]+)(?:\/\d{1,3})?$/;
  if (list.some((x) => x === "" || !cidr.test(x))) {
    throw new ConfigError([
      "TRUST_PROXY: must be empty, none, a hop count, or a list of IPs/CIDRs",
    ]);
  }
  return list;
}

/** Parses env into a typed config. Error messages name variables and never include values. */
export function parseConfig(env: Record<string, string | undefined>): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `${String(i.path[0] ?? "env")}: ${i.message}`);
    throw new ConfigError(problems);
  }
  const e = result.data;
  // Other code looks at the "https:" prefix, so "HTTPS://" must not slip past it.
  const baseUrl = e.APP_BASE_URL.replace(/^https?:/i, (scheme) => scheme.toLowerCase());
  if (baseUrl.startsWith("https:") && !e.TRUST_PROXY?.trim()) {
    throw new ConfigError([
      "TRUST_PROXY: is required when APP_BASE_URL is https. The app does not serve https itself, " +
        "so a reverse proxy is in front of it, and without this setting every visitor shares one " +
        "sign-in limit. Set it to the number of proxies in front of the app (usually 1) or to " +
        "their IPs/CIDRs. Set it to none if no proxy passes on the visitor's address.",
    ]);
  }
  return {
    databaseUrl: e.DATABASE_URL,
    appSecret: e.APP_SECRET,
    adminUsername: e.ADMIN_USERNAME,
    adminPassword: e.ADMIN_PASSWORD,
    port: e.APP_PORT,
    baseUrl,
    mediaDir: e.MEDIA_DIR,
    nodeEnv: e.NODE_ENV,
    logLevel: e.LOG_LEVEL,
    workerConcurrency: e.WORKER_CONCURRENCY,
    workerPollMs: e.WORKER_POLL_MS,
    trustProxy: parseTrustProxy(e.TRUST_PROXY),
    providerKeys: {
      anthropic: e.ANTHROPIC_API_KEY,
      openai: e.OPENAI_API_KEY,
      google: e.GOOGLE_API_KEY,
    },
  };
}

/** Loads config from process.env. Prints the problems and exits non-zero when invalid. */
export function loadConfig(): Config {
  try {
    return parseConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }
}
