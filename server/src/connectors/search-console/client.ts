import type { TokenProvider } from "./auth.js";
import { SearchConsoleError } from "./errors.js";

export { SearchConsoleError, type SearchConsoleErrorCode } from "./errors.js";

export const DEFAULT_BASE_URL = "https://www.googleapis.com/webmasters/v3";
/** The API's maximum rows per response. */
export const MAX_ROW_LIMIT = 25_000;
/** Safety stop for one query (rows = pages x row limit). */
const MAX_RESPONSES_PER_QUERY = 100;

export type PageDayRow = {
  /** YYYY-MM-DD, in Pacific Time as Search Console reports it. */
  date: string;
  page: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
};

export type PageQueryRow = {
  page: string;
  query: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
};

export type SearchConsoleClientOptions = {
  /** `https://example.com/` or `sc-domain:example.com`, exactly as `sites.list` returns it. */
  property: string;
  auth: TokenProvider;
  /** Shown in "add this account as a user" messages. */
  clientEmail: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseMs?: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Rows per response, at most 25,000. Tests lower it to exercise paging. */
  rowLimit?: number;
};

export type ConnectionTest =
  | { ok: true; property: string; permissionLevel: string; availableProperties: string[] }
  | {
      ok: false;
      code: SearchConsoleError["code"];
      error: string;
      availableProperties: string[];
    };

type DateRange = { startDate: string; endDate: string };

type ApiRow = {
  keys?: unknown;
  clicks?: unknown;
  impressions?: unknown;
  ctr?: unknown;
  position?: unknown;
};

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

export class SearchConsoleClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly rowLimit: number;

  constructor(private readonly opts: SearchConsoleClientOptions) {
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.maxRetries = opts.maxRetries ?? 3;
    this.retryBaseMs = opts.retryBaseMs ?? 1000;
    this.fetchFn = opts.fetch ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.rowLimit = Math.min(opts.rowLimit ?? MAX_ROW_LIMIT, MAX_ROW_LIMIT);
  }

  get property(): string {
    return this.opts.property;
  }

  /** Lists the properties the account can see and checks that the configured one is among them. */
  async testConnection(): Promise<ConnectionTest> {
    let sites: { siteUrl: string; permissionLevel: string }[];
    try {
      sites = await this.listSites();
    } catch (err) {
      if (err instanceof SearchConsoleError) {
        return { ok: false, code: err.code, error: err.message, availableProperties: [] };
      }
      throw err;
    }
    const available = sites.map((s) => s.siteUrl).slice(0, 20);
    const found = sites.find((s) => s.siteUrl === this.opts.property);
    if (!found) {
      return {
        ok: false,
        code: "property_not_visible",
        error: this.notVisibleMessage(),
        availableProperties: available,
      };
    }
    if (found.permissionLevel === "siteUnverifiedUser") {
      return {
        ok: false,
        code: "property_unverified",
        error: `The service account is listed on this property but is not verified. Add ${this.opts.clientEmail} as a user (Settings, Users and permissions) in Search Console.`,
        availableProperties: available,
      };
    }
    return {
      ok: true,
      property: found.siteUrl,
      permissionLevel: found.permissionLevel,
      availableProperties: available,
    };
  }

  async listSites(): Promise<{ siteUrl: string; permissionLevel: string }[]> {
    const body = await this.request("GET", "/sites");
    const entries =
      typeof body === "object" && body !== null && "siteEntry" in body
        ? (body as { siteEntry: unknown }).siteEntry
        : [];
    if (!Array.isArray(entries)) throw this.badResponse();
    const out: { siteUrl: string; permissionLevel: string }[] = [];
    for (const e of entries) {
      const r = e as { siteUrl?: unknown; permissionLevel?: unknown };
      if (typeof r.siteUrl !== "string") throw this.badResponse();
      out.push({
        siteUrl: r.siteUrl,
        permissionLevel: typeof r.permissionLevel === "string" ? r.permissionLevel : "unknown",
      });
    }
    return out;
  }

  /** One row per (date, page). Pages through all results. */
  async queryPages(range: DateRange, signal?: AbortSignal): Promise<PageDayRow[]> {
    const out: PageDayRow[] = [];
    for await (const batch of this.iteratePages(range, signal)) out.push(...batch);
    return out;
  }

  async *iteratePages(range: DateRange, signal?: AbortSignal): AsyncGenerator<PageDayRow[]> {
    for await (const rows of this.iterate(["date", "page"], range, undefined, signal)) {
      yield rows.map((r) => {
        const [date, page] = r.keys;
        return { date, page, ...r.metrics };
      });
    }
  }

  /**
   * One row per (page, query) over the range. With `pages`, one request per page is made (an
   * exact-match filter), otherwise the whole property is queried.
   */
  async queryPageQueries(
    range: DateRange & { pages?: string[]; rowLimit?: number },
    signal?: AbortSignal,
  ): Promise<PageQueryRow[]> {
    const out: PageQueryRow[] = [];
    for await (const batch of this.iteratePageQueries(range, signal)) out.push(...batch);
    return out;
  }

  async *iteratePageQueries(
    range: DateRange & { pages?: string[]; rowLimit?: number },
    signal?: AbortSignal,
  ): AsyncGenerator<PageQueryRow[]> {
    const targets: (string | undefined)[] = range.pages ?? [undefined];
    for (const page of targets) {
      for await (const rows of this.iterate(
        ["page", "query"],
        range,
        page,
        signal,
        range.rowLimit,
      )) {
        yield rows.map((r) => {
          const [p, query] = r.keys;
          return { page: p, query, ...r.metrics };
        });
      }
    }
  }

  private async *iterate(
    dimensions: ["date", "page"] | ["page", "query"],
    range: DateRange,
    exactPage: string | undefined,
    signal?: AbortSignal,
    rowLimitOverride?: number,
  ): AsyncGenerator<
    {
      keys: [string, string];
      metrics: { clicks: number; impressions: number; ctr: number; position: number };
    }[]
  > {
    const rowLimit = Math.min(rowLimitOverride ?? this.rowLimit, MAX_ROW_LIMIT);
    let startRow = 0;
    for (let n = 0; n < MAX_RESPONSES_PER_QUERY; n += 1) {
      const body = await this.request(
        "POST",
        `/sites/${encodeURIComponent(this.opts.property)}/searchAnalytics/query`,
        {
          startDate: range.startDate,
          endDate: range.endDate,
          dimensions,
          type: "web",
          // Final data only: fresh numbers are partial and get revised.
          dataState: "final",
          rowLimit,
          startRow,
          ...(exactPage
            ? {
                dimensionFilterGroups: [
                  {
                    groupType: "and",
                    filters: [{ dimension: "page", operator: "equals", expression: exactPage }],
                  },
                ],
              }
            : {}),
        },
        signal,
      );
      const rows: unknown =
        typeof body === "object" && body !== null && "rows" in body
          ? (body as { rows: unknown }).rows
          : [];
      if (!Array.isArray(rows)) throw this.badResponse();
      const parsed = (rows as ApiRow[]).map((r) => {
        if (
          !Array.isArray(r.keys) ||
          r.keys.length !== 2 ||
          typeof r.keys[0] !== "string" ||
          typeof r.keys[1] !== "string"
        ) {
          throw this.badResponse();
        }
        return {
          keys: [r.keys[0], r.keys[1]] as [string, string],
          metrics: {
            clicks: num(r.clicks),
            impressions: num(r.impressions),
            ctr: num(r.ctr),
            position: num(r.position),
          },
        };
      });
      if (parsed.length > 0) yield parsed;
      // An explicit row limit is a cap (for example the top 50 queries), not a page size.
      if (rowLimitOverride !== undefined || parsed.length < rowLimit) return;
      startRow += parsed.length;
    }
    throw new SearchConsoleError(
      "too_many_rows",
      "Search Console returned more rows than this tool reads in one query. Shorten the date range.",
    );
  }

  private notVisibleMessage(): string {
    return `The service account cannot see this property. Add ${this.opts.clientEmail} as a user in Search Console.`;
  }

  private badResponse(): SearchConsoleError {
    return new SearchConsoleError(
      "bad_response",
      "Search Console sent an answer this tool cannot read.",
    );
  }

  private async request(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const url = `${this.baseUrl}${path}`;
    let lastError: SearchConsoleError | null = null;
    let lastRetryAfter: number | null = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      signal?.throwIfAborted();
      if (attempt > 0) await this.sleep(this.backoffMs(attempt, lastRetryAfter));
      lastRetryAfter = null;
      const token = await this.opts.auth.getAccessToken();
      let res: Response;
      try {
        const timeout = AbortSignal.timeout(this.timeoutMs);
        res = await this.fetchFn(url, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
            ...(body !== undefined ? { "content-type": "application/json" } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          redirect: "error",
        });
      } catch (err) {
        if (signal?.aborted) throw err;
        lastError =
          err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")
            ? new SearchConsoleError("timeout", "Search Console did not answer in time.")
            : new SearchConsoleError("network", "Search Console could not be reached.");
        continue;
      }
      if (res.ok) {
        try {
          return await res.json();
        } catch {
          throw this.badResponse();
        }
      }
      const detail = await readErrorDetail(res);
      const err = this.toError(res.status, detail);
      if (res.status === 429 || res.status >= 500) {
        lastError = err;
        const ra = Number(res.headers.get("retry-after"));
        lastRetryAfter = Number.isFinite(ra) && ra > 0 ? ra * 1000 : null;
        continue;
      }
      throw err;
    }
    throw lastError ?? new SearchConsoleError("network", "Search Console could not be reached.");
  }

  private backoffMs(attempt: number, retryAfter: number | null): number {
    const exp = this.retryBaseMs * 2 ** (attempt - 1);
    return Math.min(Math.max(exp, retryAfter ?? 0), 60_000);
  }

  private toError(status: number, d: { reason: string; message: string }): SearchConsoleError {
    if (status === 429) {
      return new SearchConsoleError(
        "rate_limited",
        "Search Console is limiting requests. Try again later.",
        status,
      );
    }
    if (status >= 500) {
      return new SearchConsoleError(
        "unavailable",
        "Search Console is not available right now.",
        status,
      );
    }
    if (status === 401) {
      return new SearchConsoleError(
        "auth_failed",
        "Google did not accept the service account credentials.",
        status,
      );
    }
    if (status === 403) {
      if (
        /accessNotConfigured|SERVICE_DISABLED/i.test(d.reason) ||
        /has not been used|is disabled/i.test(d.message)
      ) {
        return new SearchConsoleError(
          "api_not_enabled",
          "The Google Search Console API is not enabled for the service account's Google Cloud project. Enable it in the Google Cloud console.",
          status,
        );
      }
      return new SearchConsoleError("property_not_visible", this.notVisibleMessage(), status);
    }
    if (status === 404) {
      return new SearchConsoleError("property_not_visible", this.notVisibleMessage(), status);
    }
    return new SearchConsoleError(
      "bad_response",
      `Search Console rejected the request (HTTP ${status}).`,
      status,
    );
  }
}

async function readErrorDetail(res: Response): Promise<{ reason: string; message: string }> {
  try {
    const j = (await res.json()) as {
      error?: { message?: unknown; status?: unknown; errors?: { reason?: unknown }[] };
    };
    const e = j.error;
    const reason = [e?.status, ...(e?.errors ?? []).map((x) => x.reason)]
      .filter((x): x is string => typeof x === "string")
      .join(" ");
    return { reason, message: typeof e?.message === "string" ? e.message : "" };
  } catch {
    return { reason: "", message: "" };
  }
}
