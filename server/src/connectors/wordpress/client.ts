/**
 * WordPress REST API client. Written against the REST API handbook
 * (https://developer.wordpress.org/rest-api/) and checked against a live WordPress 7.x with
 * Yoast SEO 29.x (see `server/scripts/wp-live-check.ts`).
 *
 * Auth is an Application Password sent as HTTP Basic. The base URL is set by an admin and can
 * point at localhost or a private network, so this client does NOT use `fetchPublicUrl`. See
 * "Adding a connector" in CONTRIBUTING.md.
 */

import { elementsNamed, parsePage } from "../../lib/html-parse.js";

export type WordPressErrorCode =
  | "invalid_url"
  | "network"
  | "timeout"
  | "redirect"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "rate_limited"
  | "server_error"
  | "bad_request"
  | "invalid_response"
  | "rest_unavailable"
  | "too_large";

/** Carries the HTTP status and a message that is safe to show to a user. Never the password. */
export class WordPressError extends Error {
  readonly code: WordPressErrorCode;
  readonly status: number | null;
  /** WordPress's own error code, for example `rest_cannot_create`. */
  readonly wpCode: string | null;

  constructor(
    code: WordPressErrorCode,
    userMessage: string,
    opts: { status?: number | null; wpCode?: string | null } = {},
  ) {
    super(userMessage);
    this.name = "WordPressError";
    this.code = code;
    this.status = opts.status ?? null;
    this.wpCode = opts.wpCode ?? null;
  }
}

export type WordPressClientOptions = {
  baseUrl: string;
  username: string;
  applicationPassword: string;
  /** Use `?rest_route=` instead of `/wp-json` (plain permalinks). */
  restRoute?: boolean;
  timeoutMs?: number;
  uploadTimeoutMs?: number;
  /** Extra attempts for GET requests that fail with 429, 5xx or a network error. */
  retries?: number;
  retryBaseDelayMs?: number;
  /** For tests. */
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_UPLOAD_TIMEOUT_MS = 60_000;
const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
const MAX_JSON_BYTES = 5 * 1024 * 1024;
/** Stops a listing that never ends. */
const MAX_LISTED_POSTS = 200_000;

/** Reads a response body but stops and fails when it is larger than `maxBytes`. */
async function readCapped(
  res: Response,
  maxBytes: number,
  what: string,
  truncate = false,
): Promise<Buffer> {
  const tooLarge = () => new WordPressError("too_large", `${what} is too large.`);
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > maxBytes && !truncate) {
    await res.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      if (truncate) {
        chunks.push(value);
        break;
      }
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** A URL taken from WordPress that is stored or served must be http or https. Else null. */
export function safeHttpUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.trim() === "") return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

/** Validates and normalises the site URL an admin typed. Throws WordPressError(invalid_url). */
export function normalizeBaseUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new WordPressError("invalid_url", "The site address is not a valid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new WordPressError(
      "invalid_url",
      "The site address must start with http:// or https://.",
    );
  }
  if (url.username || url.password) {
    throw new WordPressError(
      "invalid_url",
      "Do not put a username or password in the site address.",
    );
  }
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${path}`;
}

export type WpIndex = {
  name: string;
  url: string;
  namespaces: string[];
};

export type WpUser = {
  id: number;
  name: string;
  capabilities: Record<string, boolean>;
};

export type WpPostStatus = "publish" | "future" | "draft" | "pending" | "private" | "trash";

export type WpPost = {
  id: number;
  status: string;
  slug: string;
  /** Null when WordPress sent no usable http or https address. */
  link: string | null;
  title: string;
  content: string;
  excerpt: string;
  date: string | null;
  dateGmt: string | null;
  modified: string | null;
  modifiedGmt: string | null;
  categories: number[];
  tags: number[];
  featuredMedia: number;
  meta: Record<string, unknown>;
  /** True when title, content and excerpt are the raw stored values, not rendered HTML. */
  raw: boolean;
};

export type WpTerm = { id: number; name: string; slug: string; count: number; parent: number };

export type WpMedia = {
  id: number;
  slug: string;
  /** Null when WordPress sent no usable http or https address. */
  sourceUrl: string | null;
  mimeType: string;
  altText: string;
  title: string;
  /** Description field of the media item, when sent. */
  caption: string;
};

export type ListPostsOptions = {
  /** One status or several. Anything other than publish needs an authenticated user. */
  status?: WpPostStatus | "any" | WpPostStatus[];
  page?: number;
  perPage?: number;
  /** Posts to skip. WordPress ignores `page` when it is given. */
  offset?: number;
  /** Only the posts with these ids. */
  include?: number[];
  /** Ask only for these response fields. The others come back empty. */
  fields?: string[];
  /** ISO 8601. Only posts modified after this instant. */
  modifiedAfter?: string;
  search?: string;
  slug?: string;
  /** `view` returns rendered HTML, `edit` returns raw content. Default `view`. */
  context?: "view" | "edit";
  orderby?: "date" | "modified" | "id";
  order?: "asc" | "desc";
};

export type PostList = {
  posts: WpPost[];
  total: number;
  totalPages: number;
  /** The value of the `X-WP-Total` header, or null when WordPress did not send one. */
  totalHeader: number | null;
};

export type PostFields = {
  title?: string;
  content?: string;
  excerpt?: string;
  slug?: string;
  categories?: number[];
  tags?: number[];
  featuredMedia?: number;
  /** Only meta keys that WordPress (or a plugin) registered for REST are stored. */
  meta?: Record<string, string>;
  /** This client never publishes. */
  status?: "draft" | "pending";
};

type RequestOptions = {
  query?: Record<string, string | number | undefined>;
  json?: unknown;
  body?: Uint8Array;
  headers?: Record<string, string>;
  timeoutMs?: number;
};

type RawResponse = { status: number; headers: Headers; json: unknown; text: string };

const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const numList = (v: unknown): number[] =>
  Array.isArray(v) ? v.filter((x): x is number => typeof x === "number") : [];
/** `title`, `content` and `excerpt` are `{ rendered, raw? }` objects. Prefer raw. */
function textField(v: unknown): string {
  if (typeof v === "string") return v;
  if (!isRecord(v)) return "";
  return typeof v.raw === "string" ? v.raw : str(v.rendered);
}

const isRaw = (v: unknown): boolean => isRecord(v) && typeof v.raw === "string";

export function parsePost(v: unknown): WpPost {
  if (!isRecord(v) || typeof v.id !== "number") {
    throw new WordPressError("invalid_response", "WordPress returned an unexpected post format.");
  }
  const nullable = (x: unknown) => (typeof x === "string" && x !== "" ? x : null);
  return {
    id: v.id,
    status: str(v.status),
    slug: str(v.slug),
    link: safeHttpUrl(v.link),
    title: textField(v.title),
    content: textField(v.content),
    excerpt: textField(v.excerpt),
    date: nullable(v.date),
    dateGmt: nullable(v.date_gmt),
    modified: nullable(v.modified),
    modifiedGmt: nullable(v.modified_gmt),
    categories: numList(v.categories),
    tags: numList(v.tags),
    featuredMedia: num(v.featured_media),
    meta: isRecord(v.meta) ? v.meta : {},
    raw: isRaw(v.title) && isRaw(v.content) && isRaw(v.excerpt),
  };
}

function parseTerm(v: unknown): WpTerm | null {
  if (!isRecord(v) || typeof v.id !== "number") return null;
  return {
    id: v.id,
    name: str(v.name),
    slug: str(v.slug),
    count: num(v.count),
    parent: num(v.parent),
  };
}

export function parseMedia(v: unknown): WpMedia {
  if (!isRecord(v) || typeof v.id !== "number") {
    throw new WordPressError("invalid_response", "WordPress returned an unexpected media format.");
  }
  return {
    id: v.id,
    slug: str(v.slug),
    sourceUrl: safeHttpUrl(v.source_url),
    mimeType: str(v.mime_type),
    altText: str(v.alt_text),
    title: textField(v.title),
    caption: textField(v.caption),
  };
}

export class WordPressClient {
  readonly baseUrl: string;
  readonly username: string;
  readonly restRoute: boolean;
  private readonly password: string;
  private readonly timeoutMs: number;
  private readonly uploadTimeoutMs: number;
  private readonly retries: number;
  private readonly retryBaseDelayMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private indexCache: WpIndex | null = null;

  constructor(opts: WordPressClientOptions) {
    this.baseUrl = normalizeBaseUrl(opts.baseUrl);
    this.username = opts.username;
    this.password = opts.applicationPassword;
    this.restRoute = opts.restRoute ?? false;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.uploadTimeoutMs = opts.uploadTimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;
    this.retries = opts.retries ?? 2;
    this.retryBaseDelayMs = opts.retryBaseDelayMs ?? 500;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? sleepReal;
  }

  /** Link to the editor for a post. */
  editUrl(postId: number): string {
    return `${this.baseUrl}/wp-admin/post.php?post=${postId}&action=edit`;
  }

  private url(path: string, query?: RequestOptions["query"]): string {
    const params = new URLSearchParams();
    let target: string;
    if (this.restRoute) {
      params.set("rest_route", path === "" ? "/" : path);
      target = `${this.baseUrl}/`;
    } else {
      target = `${this.baseUrl}/wp-json${path === "" ? "/" : path}`;
    }
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined && v !== "") params.set(k, String(v));
    }
    const qs = params.toString();
    return qs ? `${target}?${qs}` : target;
  }

  private scrub(text: string): string {
    let out = text;
    for (const secret of [
      this.password,
      Buffer.from(`${this.username}:${this.password}`).toString("base64"),
    ]) {
      if (secret) out = out.split(secret).join("[redacted]");
    }
    return out;
  }

  private async rawRequest(
    method: string,
    path: string,
    opts: RequestOptions,
  ): Promise<RawResponse> {
    const url = this.url(path, opts.query);
    const headers: Record<string, string> = {
      accept: "application/json",
      authorization: `Basic ${Buffer.from(`${this.username}:${this.password}`).toString("base64")}`,
      ...(opts.json !== undefined ? { "content-type": "application/json" } : {}),
      ...opts.headers,
    };
    const timeoutMs = opts.timeoutMs ?? this.timeoutMs;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
        ...(opts.json !== undefined
          ? { body: JSON.stringify(opts.json) }
          : opts.body
            ? { body: opts.body as BodyInit }
            : {}),
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      if (name === "TimeoutError" || name === "AbortError") {
        throw new WordPressError(
          "timeout",
          `WordPress did not answer within ${Math.round(timeoutMs / 1000)} seconds.`,
        );
      }
      throw new WordPressError(
        "network",
        "Could not reach the WordPress site. Check the address and that the site is up.",
      );
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      // Credentials are never sent to a redirect target. The admin must use the final address.
      throw new WordPressError(
        "redirect",
        `The site redirects to ${location ? this.scrub(location) : "another address"}. Use that address as the site URL.`,
        { status: res.status },
      );
    }
    let text: string;
    try {
      text = (await readCapped(res, MAX_JSON_BYTES, "The WordPress response")).toString("utf8");
    } catch (err) {
      if (err instanceof WordPressError) throw err;
      throw new WordPressError("network", "The connection to WordPress broke while reading.");
    }
    let json: unknown = null;
    if (text !== "") {
      try {
        json = JSON.parse(text);
      } catch {
        // PHP notices can precede the JSON body. Try from the first brace.
        const start = text.search(/[[{]/);
        if (start > 0) {
          try {
            json = JSON.parse(text.slice(start));
          } catch {
            json = null;
          }
        }
      }
    }
    return { status: res.status, headers: res.headers, json, text };
  }

  private toError(res: RawResponse): WordPressError {
    const body = isRecord(res.json) ? res.json : {};
    const wpCode = typeof body.code === "string" ? body.code : null;
    const wpMessage =
      typeof body.message === "string" ? this.scrub(body.message).slice(0, 300) : "";
    const status = res.status;
    const detail = wpMessage ? ` (${wpMessage})` : "";
    if (status === 401) {
      return new WordPressError(
        "unauthorized",
        `WordPress rejected the username or application password${detail}.`,
        { status, wpCode },
      );
    }
    if (status === 403) {
      return new WordPressError(
        "forbidden",
        `This WordPress user is not allowed to do that${detail}.`,
        { status, wpCode },
      );
    }
    if (status === 404) {
      const notRest = res.json === null || wpCode === null;
      return new WordPressError(
        notRest ? "rest_unavailable" : "not_found",
        notRest
          ? "The WordPress REST API was not found at this address. Check the site URL and that the REST API is not blocked."
          : `WordPress could not find that item${detail}.`,
        { status, wpCode },
      );
    }
    if (status === 429) {
      return new WordPressError("rate_limited", "WordPress is rate limiting requests.", {
        status,
        wpCode,
      });
    }
    if (status >= 500) {
      return new WordPressError(
        "server_error",
        `WordPress returned an error (HTTP ${status})${detail}.`,
        {
          status,
          wpCode,
        },
      );
    }
    if (status === 413) {
      return new WordPressError(
        "too_large",
        "WordPress refused the upload because it is too large.",
        {
          status,
          wpCode,
        },
      );
    }
    return new WordPressError(
      "bad_request",
      `WordPress refused the request (HTTP ${status})${detail}.`,
      {
        status,
        wpCode,
      },
    );
  }

  /** Sends a request. Only GET is retried (429, 5xx, network errors, timeouts). */
  private async request(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    opts: RequestOptions = {},
  ): Promise<RawResponse> {
    const attempts = method === "GET" ? this.retries + 1 : 1;
    let lastError: WordPressError | null = null;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt > 0) {
        const retryAfter = lastError?.status === 429 ? 1 : 0;
        await this.sleep(this.retryBaseDelayMs * 2 ** (attempt - 1) * (1 + retryAfter));
      }
      try {
        const res = await this.rawRequest(method, path, opts);
        if (res.status >= 200 && res.status < 300) return res;
        const err = this.toError(res);
        if (err.code === "rate_limited" || err.code === "server_error") {
          lastError = err;
          continue;
        }
        throw err;
      } catch (err) {
        if (
          err instanceof WordPressError &&
          (err.code === "network" || err.code === "timeout") &&
          attempt < attempts - 1
        ) {
          lastError = err;
          continue;
        }
        throw err;
      }
    }
    throw lastError ?? new WordPressError("network", "Could not reach the WordPress site.");
  }

  private async json(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    opts: RequestOptions = {},
  ): Promise<{ data: unknown; headers: Headers }> {
    const res = await this.request(method, path, opts);
    if (res.json === null) {
      throw new WordPressError(
        "invalid_response",
        "WordPress did not return JSON. A security plugin or proxy may be blocking the REST API.",
        { status: res.status },
      );
    }
    return { data: res.json, headers: res.headers };
  }

  // ---------------------------------------------------------------------------------------

  /** `GET /wp-json/`: site name and the list of REST namespaces. Cached per client. */
  async getIndex(): Promise<WpIndex> {
    if (this.indexCache) return this.indexCache;
    const { data } = await this.json("GET", "/");
    if (!isRecord(data) || !Array.isArray(data.namespaces)) {
      throw new WordPressError(
        "rest_unavailable",
        "This address answered, but it does not look like the WordPress REST API.",
      );
    }
    this.indexCache = {
      name: str(data.name),
      url: str(data.url),
      namespaces: data.namespaces.filter((n): n is string => typeof n === "string"),
    };
    return this.indexCache;
  }

  async getCurrentUser(): Promise<WpUser> {
    const { data } = await this.json("GET", "/wp/v2/users/me", { query: { context: "edit" } });
    if (!isRecord(data) || typeof data.id !== "number") {
      throw new WordPressError("invalid_response", "WordPress returned an unexpected user format.");
    }
    const caps: Record<string, boolean> = {};
    if (isRecord(data.capabilities)) {
      for (const [k, v] of Object.entries(data.capabilities)) caps[k] = v === true;
    }
    return { id: data.id, name: str(data.name), capabilities: caps };
  }

  /** Best effort: the generator meta tag on the home page. Null when it is hidden. */
  private async detectVersion(): Promise<string | null> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/`, {
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return null;
      const html = (
        await readCapped(res, 200_000, "The home page", true).catch(() => null)
      )?.toString("utf8");
      if (!html) return null;
      const page = parsePage(html);
      for (const meta of page ? elementsNamed(page, ["meta"]) : []) {
        if (meta.attribs.name?.toLowerCase() !== "generator") continue;
        const version = /^WordPress\s+([\d.][^"']*)/i.exec(meta.attribs.content ?? "")?.[1];
        if (version) return version;
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Checks the address, the credentials and the capabilities this app needs. Never throws for
   * an expected problem: the result carries `ok: false` with a safe message.
   */
  async testConnection(): Promise<WordPressTestOutcome> {
    const empty = {
      siteName: null,
      wpVersion: null,
      user: null,
      capabilities: { edit_posts: false, upload_files: false, edit_published_posts: false },
      missingCapabilities: [] as string[],
      seoPlugins: { yoast: false, rankMath: false, aioseo: false },
      restRoute: this.restRoute,
    };
    let client: WordPressClient = this;
    let index: WpIndex;
    try {
      try {
        index = await client.getIndex();
      } catch (err) {
        // Plain permalinks: the REST API only answers on ?rest_route=.
        if (!this.restRoute && err instanceof WordPressError && err.code === "rest_unavailable") {
          client = new WordPressClient({ ...this.options(), restRoute: true });
          index = await client.getIndex();
        } else {
          throw err;
        }
      }
      const user = await client.getCurrentUser();
      const cap = (name: string) => user.capabilities[name] === true;
      const capabilities = {
        edit_posts: cap("edit_posts"),
        upload_files: cap("upload_files"),
        edit_published_posts: cap("edit_published_posts"),
      };
      const missing = (["edit_posts", "upload_files"] as const).filter((c) => !capabilities[c]);
      return {
        ...empty,
        ok: missing.length === 0,
        siteName: index.name,
        wpVersion: await client.detectVersion(),
        user: user.name,
        capabilities,
        missingCapabilities: missing,
        seoPlugins: {
          yoast: index.namespaces.includes("yoast/v1"),
          rankMath: index.namespaces.includes("rankmath/v1"),
          aioseo: index.namespaces.includes("aioseo/v1"),
        },
        restRoute: client.restRoute,
        error:
          missing.length > 0
            ? `This WordPress user lacks required permissions: ${missing.join(", ")}. Use an Author or Editor account.`
            : null,
        errorCode: missing.length > 0 ? "missing_capabilities" : null,
      };
    } catch (err) {
      if (err instanceof WordPressError) {
        return { ...empty, ok: false, error: err.message, errorCode: err.code };
      }
      throw err;
    }
  }

  private options(): WordPressClientOptions {
    return {
      baseUrl: this.baseUrl,
      username: this.username,
      applicationPassword: this.password,
      restRoute: this.restRoute,
      timeoutMs: this.timeoutMs,
      uploadTimeoutMs: this.uploadTimeoutMs,
      retries: this.retries,
      retryBaseDelayMs: this.retryBaseDelayMs,
      fetchImpl: this.fetchImpl,
      sleep: this.sleep,
    };
  }

  /** Lists posts. Pagination comes from the `X-WP-Total` and `X-WP-TotalPages` headers. */
  async listPosts(opts: ListPostsOptions = {}): Promise<PostList> {
    const status = Array.isArray(opts.status) ? opts.status.join(",") : opts.status;
    const page = opts.page ?? 1;
    let data: unknown;
    let headers: Headers;
    try {
      ({ data, headers } = await this.json("GET", "/wp/v2/posts", {
        query: {
          status,
          page,
          per_page: opts.perPage ?? 100,
          offset: opts.offset,
          include: opts.include?.join(","),
          _fields: opts.fields?.join(","),
          modified_after: opts.modifiedAfter,
          search: opts.search,
          slug: opts.slug,
          context: opts.context ?? "view",
          orderby: opts.orderby,
          order: opts.order,
        },
      }));
    } catch (err) {
      // A page past the end is a 400 `rest_post_invalid_page_number`.
      if (err instanceof WordPressError && err.wpCode === "rest_post_invalid_page_number") {
        return { posts: [], total: 0, totalPages: 0, totalHeader: null };
      }
      throw err;
    }
    if (!Array.isArray(data)) {
      throw new WordPressError("invalid_response", "WordPress returned an unexpected post list.");
    }
    const headerRaw = headers.get("x-wp-total");
    const totalHeader =
      headerRaw !== null && Number.isFinite(Number(headerRaw)) ? Number(headerRaw) : null;
    const total = Number(headerRaw ?? data.length);
    const totalPages = Number(headers.get("x-wp-totalpages") ?? (data.length > 0 ? 1 : 0));
    return {
      posts: data.map(parsePost),
      total: Number.isFinite(total) ? total : data.length,
      totalPages: Number.isFinite(totalPages) ? totalPages : 1,
      totalHeader,
    };
  }

  /**
   * Walks all posts of a listing. A response that is too large is asked for again with half the
   * page size. A single post that is still too large is passed to `onTooLarge` (without its
   * content) and skipped.
   */
  async *iteratePosts(
    opts: Omit<ListPostsOptions, "page" | "offset"> & { onTooLarge?: (post: WpPost) => void } = {},
  ): AsyncGenerator<WpPost[]> {
    const { onTooLarge, ...query } = opts;
    const perPage = opts.perPage ?? 100;
    let size = perPage;
    let offset = 0;
    for (;;) {
      let res: PostList;
      try {
        res = await this.listPosts({ ...query, perPage: size, offset });
      } catch (err) {
        if (!(err instanceof WordPressError) || err.code !== "too_large") throw err;
        if (size > 1) {
          size = Math.floor(size / 2);
          continue;
        }
        if (!onTooLarge) throw err;
        res = await this.listPosts({
          ...query,
          perPage: 1,
          offset,
          fields: ["id", "status", "slug", "link"],
        });
        for (const p of res.posts) onTooLarge(p);
        res.posts = [];
        offset += 1;
        size = perPage;
        if (res.totalHeader !== null && offset >= res.totalHeader) return;
        continue;
      }
      if (res.posts.length > 0) yield res.posts;
      offset += size;
      // Without the total header (some proxies strip it) a full page means there may be more.
      const done = res.totalHeader !== null ? offset >= res.totalHeader : res.posts.length < size;
      if (done) return;
      if (offset > MAX_LISTED_POSTS) {
        throw new WordPressError("invalid_response", "Too many pages of posts.");
      }
    }
  }

  async getPost(id: number, context: "view" | "edit" = "edit"): Promise<WpPost | null> {
    try {
      const { data } = await this.json("GET", `/wp/v2/posts/${id}`, { query: { context } });
      return parsePost(data);
    } catch (err) {
      if (err instanceof WordPressError && err.status === 404) return null;
      throw err;
    }
  }

  private async listTerms(kind: "categories" | "tags"): Promise<WpTerm[]> {
    const out: WpTerm[] = [];
    for (let page = 1; page <= 50; page += 1) {
      let data: unknown;
      let headers: Headers;
      try {
        ({ data, headers } = await this.json("GET", `/wp/v2/${kind}`, {
          query: { per_page: 100, page, context: "view" },
        }));
      } catch (err) {
        if (err instanceof WordPressError && err.status === 400 && page > 1) break;
        throw err;
      }
      if (!Array.isArray(data)) break;
      for (const t of data) {
        const term = parseTerm(t);
        if (term) out.push(term);
      }
      const totalPages = headers.get("x-wp-totalpages");
      if (totalPages !== null ? page >= Number(totalPages) : data.length < 100) break;
    }
    return out;
  }

  listCategories(): Promise<WpTerm[]> {
    return this.listTerms("categories");
  }

  listTags(): Promise<WpTerm[]> {
    return this.listTerms("tags");
  }

  /**
   * Creates a tag. When WordPress answers that the tag exists (`term_exists`), the existing
   * term is returned. Categories have no such method: they are never created by this app.
   */
  async createTag(name: string): Promise<WpTerm> {
    try {
      const { data } = await this.json("POST", "/wp/v2/tags", { json: { name } });
      const term = parseTerm(data);
      if (!term) throw new WordPressError("invalid_response", "WordPress returned no tag.");
      return term;
    } catch (err) {
      if (err instanceof WordPressError && err.wpCode === "term_exists") {
        const hit = (await this.listTags()).find(
          (t) => t.name.toLowerCase() === name.toLowerCase(),
        );
        if (hit) return hit;
      }
      throw err;
    }
  }

  private postBody(f: PostFields): Record<string, unknown> {
    return {
      ...(f.title !== undefined ? { title: f.title } : {}),
      ...(f.content !== undefined ? { content: f.content } : {}),
      ...(f.excerpt !== undefined ? { excerpt: f.excerpt } : {}),
      ...(f.slug !== undefined && f.slug !== "" ? { slug: f.slug } : {}),
      ...(f.categories !== undefined ? { categories: f.categories } : {}),
      ...(f.tags !== undefined ? { tags: f.tags } : {}),
      ...(f.featuredMedia !== undefined ? { featured_media: f.featuredMedia } : {}),
      ...(f.meta !== undefined ? { meta: f.meta } : {}),
      ...(f.status !== undefined ? { status: f.status } : {}),
    };
  }

  /** Creates a post with status `draft`. Not retried: callers make it idempotent. */
  async createDraft(fields: PostFields): Promise<WpPost> {
    const { data } = await this.json("POST", "/wp/v2/posts", {
      json: { ...this.postBody(fields), status: fields.status ?? "draft" },
    });
    return parsePost(data);
  }

  async updatePost(id: number, fields: PostFields): Promise<WpPost> {
    const { data } = await this.json("POST", `/wp/v2/posts/${id}`, { json: this.postBody(fields) });
    return parsePost(data);
  }

  /**
   * Finds posts whose raw content contains `marker`, in any status except trash. Uses the
   * REST search (title, excerpt and content), then checks the raw content, so a fuzzy match
   * is never returned.
   */
  async findPostsByMarker(marker: string): Promise<WpPost[]> {
    const { posts } = await this.listPosts({
      status: "any",
      search: marker,
      context: "edit",
      perPage: 20,
    });
    return posts.filter((p) => p.content.includes(marker));
  }

  async findPostsBySlug(slug: string, status: WpPostStatus | "any" = "any"): Promise<WpPost[]> {
    const { posts } = await this.listPosts({ status, slug, context: "edit", perPage: 20 });
    return posts;
  }

  /**
   * Saves proposed content against an existing post without touching the live page. It uses
   * `POST /wp/v2/posts/<id>/autosaves`: for a published post WordPress stores the content as an
   * autosave revision (post type `revision`, name `<id>-autosave-v1`). The public page is
   * unchanged and the editor offers the autosave when the post is opened. A second call by the
   * same user replaces the first. For a DRAFT post by the same author WordPress updates the
   * draft itself instead, which is the same outcome for an unpublished post.
   */
  async saveAutosave(
    postId: number,
    fields: { title: string; content: string; excerpt?: string },
  ): Promise<{ autosaveId: number }> {
    const { data } = await this.json("POST", `/wp/v2/posts/${postId}/autosaves`, {
      json: {
        title: fields.title,
        content: fields.content,
        ...(fields.excerpt !== undefined ? { excerpt: fields.excerpt } : {}),
      },
    });
    if (!isRecord(data) || typeof data.id !== "number") {
      throw new WordPressError(
        "invalid_response",
        "WordPress returned an unexpected autosave format.",
      );
    }
    return { autosaveId: data.id };
  }

  async getLatestAutosave(postId: number): Promise<WpPost | null> {
    const { data } = await this.json("GET", `/wp/v2/posts/${postId}/autosaves`, {
      query: { context: "edit" },
    });
    if (!Array.isArray(data) || data.length === 0) return null;
    const first = data[0] as unknown;
    if (!isRecord(first) || typeof first.id !== "number") return null;
    return parsePost({ status: "inherit", ...first });
  }

  async uploadMedia(input: {
    bytes: Uint8Array;
    filename: string;
    mediaType: string;
    altText?: string;
    title?: string;
  }): Promise<WpMedia> {
    const safeName = input.filename.replace(/[^A-Za-z0-9._-]/g, "-");
    const { data } = await this.json("POST", "/wp/v2/media", {
      body: input.bytes,
      headers: {
        "content-type": input.mediaType,
        "content-disposition": `attachment; filename="${safeName}"`,
      },
      timeoutMs: this.uploadTimeoutMs,
    });
    let media = parseMedia(data);
    if (input.altText || input.title) media = await this.updateMedia(media.id, input);
    return media;
  }

  /** Sets the alt text and title of a media item. Empty values are left as they are. */
  async updateMedia(id: number, texts: { altText?: string; title?: string }): Promise<WpMedia> {
    const { data } = await this.json("POST", `/wp/v2/media/${id}`, {
      json: {
        ...(texts.altText ? { alt_text: texts.altText } : {}),
        ...(texts.title ? { title: texts.title } : {}),
      },
    });
    return parseMedia(data);
  }

  async getMedia(id: number): Promise<WpMedia | null> {
    try {
      const { data } = await this.json("GET", `/wp/v2/media/${id}`, { query: { context: "view" } });
      return parseMedia(data);
    } catch (err) {
      if (err instanceof WordPressError && err.status === 404) return null;
      throw err;
    }
  }

  async findMediaBySlug(slug: string): Promise<WpMedia | null> {
    const { data } = await this.json("GET", "/wp/v2/media", {
      query: { slug, per_page: 5, context: "view" },
    });
    if (!Array.isArray(data) || data.length === 0) return null;
    return parseMedia(data[0]);
  }

  /** One page of the media library, newest first. A page past the end returns an empty list. */
  async listMedia(
    opts: { page?: number; perPage?: number; mediaType?: "image" | "video" | "audio" } = {},
  ): Promise<{
    media: WpMedia[];
    total: number;
    totalPages: number;
  }> {
    let data: unknown;
    let headers: Headers;
    try {
      ({ data, headers } = await this.json("GET", "/wp/v2/media", {
        query: {
          page: opts.page ?? 1,
          per_page: opts.perPage ?? 100,
          context: "view",
          media_type: opts.mediaType,
          orderby: "date",
          order: "desc",
        },
      }));
    } catch (err) {
      if (err instanceof WordPressError && err.wpCode === "rest_post_invalid_page_number") {
        return { media: [], total: 0, totalPages: 0 };
      }
      throw err;
    }
    if (!Array.isArray(data)) {
      throw new WordPressError("invalid_response", "WordPress returned an unexpected media list.");
    }
    return {
      media: data.map(parseMedia),
      total: Number(headers.get("x-wp-total") ?? data.length),
      totalPages: Number(headers.get("x-wp-totalpages") ?? 1),
    };
  }

  /**
   * Downloads a file from the media library. Only addresses on the connected site are allowed,
   * and no credentials are sent.
   */
  async downloadMedia(url: string): Promise<{ bytes: Buffer; mediaType: string }> {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      throw new WordPressError("invalid_url", "The media address is not a valid URL.");
    }
    if (target.origin !== new URL(this.baseUrl).origin) {
      throw new WordPressError(
        "invalid_url",
        "The media file is not on the connected WordPress site.",
      );
    }
    let res: Response;
    try {
      res = await this.fetchImpl(target, {
        redirect: "manual",
        signal: AbortSignal.timeout(this.uploadTimeoutMs),
      });
    } catch {
      throw new WordPressError("network", "Could not download the media file.");
    }
    if (!res.ok) {
      throw new WordPressError(
        "not_found",
        `The media file could not be downloaded (HTTP ${res.status}).`,
        {
          status: res.status,
        },
      );
    }
    let bytes: Buffer;
    try {
      bytes = await readCapped(res, MAX_DOWNLOAD_BYTES, "The media file");
    } catch (err) {
      if (err instanceof WordPressError) throw err;
      throw new WordPressError("network", "Could not download the media file.");
    }
    return { bytes, mediaType: res.headers.get("content-type") ?? "application/octet-stream" };
  }
}

export type WordPressTestOutcome = {
  ok: boolean;
  siteName: string | null;
  wpVersion: string | null;
  user: string | null;
  capabilities: { edit_posts: boolean; upload_files: boolean; edit_published_posts: boolean };
  missingCapabilities: string[];
  seoPlugins: { yoast: boolean; rankMath: boolean; aioseo: boolean };
  restRoute: boolean;
  error: string | null;
  errorCode: string | null;
};
