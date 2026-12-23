import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * In-process mock of the Google endpoints this connector uses: the OAuth token endpoint, sites.list
 * and searchAnalytics.query. For tests only, no real network. Written from Google's published
 * documentation; it has never been compared with the live service.
 */

export type MockPageDay = {
  date: string;
  page: string;
  clicks: number;
  impressions: number;
  position: number;
};
export type MockPageQuery = MockPageDay & { query: string };

export type MockRequest = {
  method: string;
  path: string;
  authorized: boolean;
  body: unknown;
};

export class SearchConsoleMock {
  /** siteUrl to permission level. */
  readonly sites = new Map<string, string>();
  pageDays: MockPageDay[] = [];
  pageQueries: MockPageQuery[] = [];
  readonly log: MockRequest[] = [];
  readonly tokens: { assertionIss: string; scope: string }[] = [];
  baseUrl = "";
  private readonly accessToken = "mock-access-token";
  private failures: { remaining: number; status: number; match: RegExp; retryAfter?: number }[] =
    [];
  private server: Server | null = null;

  constructor(readonly serviceAccountEmail = "reader@project.iam.gserviceaccount.com") {}

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err) => {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: { message: String(err) } }));
      });
    });
    const server = this.server;
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    this.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    const s = this.server;
    this.server = null;
    s?.closeAllConnections();
    await new Promise<void>((resolve) => (s ? s.close(() => resolve()) : resolve()));
  }

  /** Base URL to give the client, like `https://www.googleapis.com/webmasters/v3`. */
  get apiBaseUrl(): string {
    return `${this.baseUrl}/webmasters/v3`;
  }

  /** A fetch that sends Google's token endpoint to this mock. Give it to the JWT token provider. */
  readonly tokenFetch: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const target = url.replace("https://oauth2.googleapis.com/token", `${this.baseUrl}/token`);
    return fetch(target, init);
  };

  clearLog(): void {
    this.log.length = 0;
  }

  /** Answers the next `count` requests whose "METHOD /path" matches with this status. */
  failNext(count: number, status: number, match: RegExp = /./, retryAfter?: number): void {
    this.failures.push({ remaining: count, status, match, ...(retryAfter ? { retryAfter } : {}) });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", this.baseUrl);
    const method = req.method ?? "GET";
    const raw = await readBody(req);
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
      res.end(JSON.stringify(body));
    };

    if (method === "POST" && url.pathname === "/token") {
      const form = new URLSearchParams(raw);
      const assertion = form.get("assertion") ?? "";
      const claims = decodeJwtClaims(assertion);
      if (form.get("grant_type") !== "urn:ietf:params:oauth:grant-type:jwt-bearer" || !claims) {
        return send(400, { error: "invalid_grant", error_description: "Bad assertion" });
      }
      this.tokens.push({ assertionIss: String(claims.iss), scope: String(claims.scope) });
      if (claims.iss !== this.serviceAccountEmail) {
        return send(400, { error: "invalid_grant", error_description: "Unknown account" });
      }
      return send(200, { access_token: this.accessToken, expires_in: 3600, token_type: "Bearer" });
    }

    const authorized = req.headers.authorization === `Bearer ${this.accessToken}`;
    const path = url.pathname;
    let body: unknown = null;
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
    }
    this.log.push({ method, path, authorized, body });

    const label = `${method} ${path}`;
    const fail = this.failures.find((f) => f.remaining > 0 && f.match.test(label));
    if (fail) {
      fail.remaining -= 1;
      return send(
        fail.status,
        { error: { code: fail.status, message: "Injected failure", status: "UNAVAILABLE" } },
        fail.retryAfter ? { "retry-after": String(fail.retryAfter) } : {},
      );
    }
    if (!authorized) {
      return send(401, { error: { code: 401, message: "Invalid credentials" } });
    }

    if (method === "GET" && path === "/webmasters/v3/sites") {
      return send(200, {
        siteEntry: [...this.sites].map(([siteUrl, permissionLevel]) => ({
          siteUrl,
          permissionLevel,
        })),
      });
    }

    const m = /^\/webmasters\/v3\/sites\/([^/]+)\/searchAnalytics\/query$/.exec(path);
    if (method === "POST" && m) {
      const site = decodeURIComponent(m[1] ?? "");
      if (!this.sites.has(site)) {
        return send(403, {
          error: {
            code: 403,
            message: "User does not have sufficient permission for site",
            errors: [{ reason: "forbidden" }],
          },
        });
      }
      return send(200, this.query(body as QueryBody));
    }
    return send(404, { error: { code: 404, message: "Not found" } });
  }

  private query(b: QueryBody): { rows: unknown[]; responseAggregationType: string } {
    const dims = b.dimensions ?? [];
    const exact = b.dimensionFilterGroups?.[0]?.filters?.find((f) => f.dimension === "page");
    const inRange = (d: string) => d >= b.startDate && d <= b.endDate;
    const source: MockPageQuery[] = dims.includes("query")
      ? this.pageQueries
      : this.pageDays.map((r) => ({ ...r, query: "" }));
    const groups = new Map<
      string,
      { keys: string[]; clicks: number; impressions: number; posImpr: number }
    >();
    for (const r of source) {
      if (!inRange(r.date)) continue;
      if (exact && r.page !== exact.expression) continue;
      const keys = dims.map((d) => (d === "date" ? r.date : d === "page" ? r.page : r.query));
      const k = keys.join("\u0000");
      const g = groups.get(k) ?? { keys, clicks: 0, impressions: 0, posImpr: 0 };
      g.clicks += r.clicks;
      g.impressions += r.impressions;
      g.posImpr += r.position * r.impressions;
      groups.set(k, g);
    }
    const rows = [...groups.values()].map((g) => ({
      keys: g.keys,
      clicks: g.clicks,
      impressions: g.impressions,
      ctr: g.impressions > 0 ? g.clicks / g.impressions : 0,
      position: g.impressions > 0 ? g.posImpr / g.impressions : 0,
    }));
    if (dims[0] === "date")
      rows.sort(
        (a, b2) =>
          (a.keys[0] ?? "").localeCompare(b2.keys[0] ?? "") ||
          (a.keys[1] ?? "").localeCompare(b2.keys[1] ?? ""),
      );
    else rows.sort((a, b2) => b2.clicks - a.clicks || (a.keys.join() < b2.keys.join() ? -1 : 1));
    const start = b.startRow ?? 0;
    const limit = Math.min(b.rowLimit ?? 1000, 25_000);
    return { rows: rows.slice(start, start + limit), responseAggregationType: "byProperty" };
  }
}

type QueryBody = {
  startDate: string;
  endDate: string;
  dimensions?: string[];
  rowLimit?: number;
  startRow?: number;
  dimensionFilterGroups?: {
    filters?: { dimension: string; operator: string; expression: string }[];
  }[];
};

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function decodeJwtClaims(jwt: string): Record<string, unknown> | null {
  const part = jwt.split(".")[1];
  if (!part) return null;
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}
