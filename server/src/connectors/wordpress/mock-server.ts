import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * In-process mock of the WordPress REST endpoints this app uses. For tests only: no real
 * network. Behaviour follows what the live check showed against WordPress 7.x with Yoast 29.
 */

export type MockPost = {
  id: number;
  status: string;
  slug: string;
  title: string;
  content: string;
  excerpt: string;
  date: string;
  modified: string;
  categories: number[];
  tags: number[];
  featuredMedia: number;
  meta: Record<string, string>;
  /** Overrides the `link` WordPress sends, to test untrusted values. */
  link?: string;
};

export type MockMedia = {
  id: number;
  slug: string;
  file: string;
  mimeType: string;
  altText: string;
  title: string;
  bytes: Buffer;
};

export type MockRequest = {
  method: string;
  path: string;
  query: Record<string, string>;
  /** True when the request carried correct Basic credentials. */
  authenticated: boolean;
  body: unknown;
};

export type MockOptions = {
  username?: string;
  password?: string;
  /** Registers `yoast/v1` and the Yoast meta keys. Default true. */
  yoast?: boolean;
  /** Registers the Yoast focus keyphrase for REST like the title and description. Default true. */
  focusKeyword?: boolean;
  /** Capabilities of the authenticated user. */
  capabilities?: Record<string, boolean>;
  /** Answer only on `/?rest_route=` like a site with plain permalinks. */
  restRouteOnly?: boolean;
};

const YOAST_KEYS = ["_yoast_wpseo_title", "_yoast_wpseo_metadesc", "_yoast_wpseo_focuskw"];

function isoNow(offsetMs = 0): string {
  return new Date(Date.now() + offsetMs).toISOString().replace(/\.\d{3}Z$/, "");
}

export class WordPressMock {
  readonly posts = new Map<number, MockPost>();
  readonly autosaves = new Map<
    number,
    { id: number; title: string; content: string; excerpt: string }
  >();
  readonly media = new Map<number, MockMedia>();
  readonly categories = [
    { id: 1, name: "Uncategorized", slug: "uncategorized", count: 0, parent: 0 },
    { id: 2, name: "Guides", slug: "guides", count: 0, parent: 0 },
  ];
  readonly tags = [{ id: 10, name: "soil", slug: "soil", count: 0, parent: 0 }];
  readonly log: MockRequest[] = [];
  readonly username: string;
  readonly password: string;
  baseUrl = "";

  /** Answer the next N matching requests with this status. */
  private failures: { remaining: number; status: number; match: RegExp }[] = [];
  /** Perform the request, then close the socket without answering. */
  private drops: { remaining: number; match: RegExp }[] = [];
  delayMs = 0;
  autosavesEnabled = true;
  mediaRejectStatus: number | null = null;
  /** Leave out the `X-WP-Total` and `X-WP-TotalPages` headers, like a proxy that strips them. */
  omitTotalHeader = false;
  /** Runs after every answered post listing, for example to change a post between two pages. */
  afterPostList: ((query: Record<string, string>) => void) | null = null;

  private nextId = 100;
  private server: Server | null = null;
  private readonly opts: Required<Pick<MockOptions, "yoast" | "restRouteOnly">> & MockOptions;

  constructor(opts: MockOptions = {}) {
    this.username = opts.username ?? "editor-user";
    this.password = opts.password ?? "abcd efgh ijkl mnop qrst uvwx";
    this.opts = { yoast: true, restRouteOnly: false, ...opts };
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err) => {
        res.statusCode = 500;
        res.end(JSON.stringify({ code: "mock_error", message: String(err) }));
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

  /** Fails the next `count` requests whose "METHOD /path" matches. */
  failNext(count: number, status: number, match: RegExp = /./): void {
    this.failures.push({ remaining: count, status, match });
  }

  /** The next matching request is carried out, but the connection is cut before the answer. */
  dropResponse(match: RegExp, count = 1): void {
    this.drops.push({ remaining: count, match });
  }

  /** Removes pending failure and drop rules. */
  clearFaults(): void {
    this.failures = [];
    this.drops = [];
    this.mediaRejectStatus = null;
    this.omitTotalHeader = false;
    this.afterPostList = null;
  }

  clearLog(): void {
    this.log.length = 0;
  }

  requests(match: RegExp): MockRequest[] {
    return this.log.filter((r) => match.test(`${r.method} ${r.path}`));
  }

  /** Adds a media library item. `file` is its name under /wp-content/uploads. */
  addMedia(m: Partial<MockMedia> & { file: string; bytes: Buffer }): MockMedia {
    const id = m.id ?? this.nextId++;
    const item: MockMedia = {
      id,
      slug: m.slug ?? m.file.replace(/\.[^.]+$/, "").toLowerCase(),
      file: m.file,
      mimeType: m.mimeType ?? "image/png",
      altText: m.altText ?? "",
      title: m.title ?? m.file,
      bytes: m.bytes,
    };
    this.media.set(id, item);
    return item;
  }

  addPost(p: Partial<MockPost> & { title: string }): MockPost {
    const id = p.id ?? this.nextId++;
    const post: MockPost = {
      id,
      status: "publish",
      slug: p.title.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      content: "",
      excerpt: "",
      date: isoNow(-60_000),
      modified: isoNow(-60_000),
      categories: [],
      tags: [],
      featuredMedia: 0,
      meta: {},
      ...p,
    };
    this.posts.set(id, post);
    return post;
  }

  removePost(id: number): void {
    this.posts.delete(id);
  }

  private postJson(p: MockPost, context: string) {
    const meta: Record<string, string> = {};
    if (this.opts.yoast) for (const k of this.yoastKeys()) meta[k] = p.meta[k] ?? "";
    const field = (v: string, wrap = true) => {
      const rendered = wrap ? `<p>${v}</p>` : v;
      return context === "edit" ? { raw: v, rendered } : { rendered };
    };
    return {
      id: p.id,
      date: p.date,
      date_gmt: p.date,
      modified: p.modified,
      modified_gmt: p.modified,
      slug: p.slug,
      status: p.status,
      link: p.link ?? `${this.baseUrl}/${p.slug}/`,
      title: field(p.title, false),
      content: field(p.content),
      excerpt: field(p.excerpt),
      featured_media: p.featuredMedia,
      categories: p.categories,
      tags: p.tags,
      meta,
    };
  }

  private mediaJson(m: MockMedia) {
    return {
      id: m.id,
      slug: m.slug,
      source_url: `${this.baseUrl}/wp-content/uploads/${m.file}`,
      mime_type: m.mimeType,
      alt_text: m.altText,
      title: { rendered: m.title },
      caption: { rendered: "" },
    };
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://mock");
    const query = Object.fromEntries(url.searchParams.entries());
    let path = url.pathname;
    if (this.opts.restRouteOnly) {
      if (path === "/" && query.rest_route) {
        path = `/wp-json${query.rest_route}`;
        delete query.rest_route;
      } else if (path.startsWith("/wp-json")) {
        res.statusCode = 404;
        res.setHeader("content-type", "text/html");
        res.end("<html>not found</html>");
        return;
      }
    } else if (query.rest_route) {
      path = `/wp-json${query.rest_route}`;
      delete query.rest_route;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks);
    const contentType = req.headers["content-type"] ?? "";
    let body: unknown = null;
    if (contentType.includes("json") && raw.length > 0) body = JSON.parse(raw.toString("utf8"));

    const expected = `Basic ${Buffer.from(`${this.username}:${this.password}`).toString("base64")}`;
    const authenticated = req.headers.authorization === expected;
    const method = req.method ?? "GET";
    this.log.push({ method, path: path.replace(/^\/wp-json/, ""), query, authenticated, body });

    const key = `${method} ${path.replace(/^\/wp-json/, "")}`;
    if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
    const fail = this.failures.find((f) => f.remaining > 0 && f.match.test(key));
    if (fail) {
      fail.remaining -= 1;
      this.send(res, fail.status, { code: "mock_failure", message: "Simulated failure." });
      return;
    }

    const drop = this.drops.find((d) => d.remaining > 0 && d.match.test(key));
    if (drop) drop.remaining -= 1;
    const respond = (status: number, data: unknown, headers: Record<string, string> = {}) => {
      if (drop) {
        res.socket?.destroy();
        return;
      }
      this.send(res, status, data, headers);
    };

    // Public pieces first.
    if (path === "/" && method === "GET") {
      res.setHeader("content-type", "text/html");
      res.end('<html><head><meta name="generator" content="WordPress 6.9.1" /></head></html>');
      return;
    }
    if (path.startsWith("/wp-content/uploads/") && method === "GET") {
      const file = path.slice("/wp-content/uploads/".length);
      const m = [...this.media.values()].find((x) => x.file === file);
      if (!m) {
        res.statusCode = 404;
        res.end("not found");
        return;
      }
      res.setHeader("content-type", m.mimeType);
      res.end(m.bytes);
      return;
    }
    if (path === "/wp-json/" || path === "/wp-json") {
      const namespaces = ["oembed/1.0", "wp/v2"];
      if (this.opts.yoast) namespaces.push("yoast/v1");
      respond(200, { name: "Mock Site", url: this.baseUrl, namespaces });
      return;
    }
    if (!authenticated) {
      respond(401, { code: "rest_forbidden", message: "Sorry, you are not allowed to do that." });
      return;
    }
    const p = path.replace(/^\/wp-json\/wp\/v2/, "");
    if (p === "/users/me" && method === "GET") {
      respond(200, {
        id: 1,
        name: "Mock Editor",
        capabilities: this.opts.capabilities ?? {
          edit_posts: true,
          upload_files: true,
          edit_published_posts: true,
        },
      });
      return;
    }
    if (p === "/tags" && method === "POST") {
      const name = String((body as Record<string, unknown> | null)?.name ?? "").trim();
      if (name === "") {
        respond(400, { code: "rest_invalid_param", message: "name is required" });
        return;
      }
      const existing = this.tags.find((t) => t.name.toLowerCase() === name.toLowerCase());
      if (existing) {
        respond(400, {
          code: "term_exists",
          message: "A term with the name provided already exists.",
        });
        return;
      }
      const id = Math.max(100, ...this.tags.map((t) => t.id)) + 1;
      const tag = {
        id,
        name,
        slug: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        count: 0,
        parent: 0,
      };
      this.tags.push(tag);
      respond(201, tag);
      return;
    }
    if ((p === "/categories" || p === "/tags") && method === "GET") {
      const list = p === "/categories" ? this.categories : this.tags;
      const perPage = Math.min(100, Number(query.per_page ?? 10));
      const page = Number(query.page ?? 1);
      // Terms have no error for a page past the end: the list is empty.
      respond(200, list.slice((page - 1) * perPage, page * perPage), {
        "x-wp-total": String(list.length),
        "x-wp-totalpages": String(Math.ceil(list.length / perPage)),
      });
      return;
    }
    if (p === "/posts" && method === "GET") {
      this.listPosts(query, respond);
      this.afterPostList?.(query);
      return;
    }
    if (p === "/posts" && method === "POST") {
      const post = this.addPost({
        title: "",
        status: "draft",
        ...this.fields(body as Record<string, unknown>),
      });
      post.date = post.modified = isoNow();
      respond(201, this.postJson(post, "edit"));
      return;
    }
    const postMatch = /^\/posts\/(\d+)(\/autosaves)?$/.exec(p);
    if (postMatch) {
      const post = this.posts.get(Number(postMatch[1]));
      if (!post) {
        respond(404, { code: "rest_post_invalid_id", message: "Invalid post ID." });
        return;
      }
      if (postMatch[2]) {
        if (!this.autosavesEnabled) {
          respond(404, { code: "rest_no_route", message: "No route was found." });
          return;
        }
        if (method === "POST") {
          const b = body as Record<string, string>;
          if (post.status === "publish") {
            const a = {
              id: this.nextId++,
              title: b.title ?? "",
              content: b.content ?? "",
              excerpt: b.excerpt ?? "",
            };
            const prior = this.autosaves.get(post.id);
            if (prior) a.id = prior.id;
            this.autosaves.set(post.id, a);
            respond(200, { id: a.id, parent: post.id, ...this.fieldJson(a) });
          } else {
            Object.assign(post, this.fields(b));
            respond(200, { id: post.id, parent: post.id, ...this.fieldJson(post) });
          }
          return;
        }
        const a = this.autosaves.get(post.id);
        respond(200, a ? [{ id: a.id, parent: post.id, ...this.fieldJson(a) }] : []);
        return;
      }
      if (method === "GET") {
        respond(200, this.postJson(post, query.context ?? "view"));
        return;
      }
      if (method === "POST") {
        Object.assign(post, this.fields(body as Record<string, unknown>, post.meta));
        post.modified = isoNow();
        respond(200, this.postJson(post, "edit"));
        return;
      }
    }
    if (p === "/media" && method === "GET") {
      // Newest first, like WordPress with orderby=date&order=desc (ids grow with time here).
      const all = [...this.media.values()]
        .filter((m) => !query.slug || m.slug === query.slug)
        .filter((m) => !query.media_type || m.mimeType.startsWith(`${query.media_type}/`))
        .sort((a, b) => b.id - a.id);
      const perPage = Math.min(100, Number(query.per_page ?? 10));
      const page = Number(query.page ?? 1);
      const totalPages = Math.max(1, Math.ceil(all.length / perPage));
      if (page > 1 && page > totalPages) {
        respond(400, {
          code: "rest_post_invalid_page_number",
          message: "The page number requested is larger than the number of pages available.",
        });
        return;
      }
      respond(
        200,
        all.slice((page - 1) * perPage, page * perPage).map((m) => this.mediaJson(m)),
        {
          "x-wp-total": String(all.length),
          "x-wp-totalpages": String(totalPages),
        },
      );
      return;
    }
    if (p === "/media" && method === "POST") {
      if (this.mediaRejectStatus) {
        respond(this.mediaRejectStatus, { code: "rest_upload_failed", message: "Upload refused." });
        return;
      }
      const disposition = String(req.headers["content-disposition"] ?? "");
      const file = /filename="([^"]+)"/.exec(disposition)?.[1] ?? "upload.bin";
      const slug = file.replace(/\.[^.]+$/, "").toLowerCase();
      const m: MockMedia = {
        id: this.nextId++,
        slug,
        file,
        mimeType: String(contentType),
        altText: "",
        title: slug,
        bytes: raw,
      };
      this.media.set(m.id, m);
      respond(201, this.mediaJson(m));
      return;
    }
    const mediaMatch = /^\/media\/(\d+)$/.exec(p);
    if (mediaMatch) {
      const m = this.media.get(Number(mediaMatch[1]));
      if (!m) {
        respond(404, { code: "rest_post_invalid_id", message: "Invalid media ID." });
        return;
      }
      if (method === "POST") {
        const b = body as Record<string, string>;
        if (b.alt_text !== undefined) m.altText = b.alt_text;
        if (b.title !== undefined) m.title = b.title;
      }
      respond(200, this.mediaJson(m));
      return;
    }
    respond(404, { code: "rest_no_route", message: "No route was found matching the URL." });
  }

  private fieldJson(v: { title: string; content: string; excerpt: string }) {
    const f = (s: string) => ({ raw: s, rendered: `<p>${s}</p>` });
    return { title: f(v.title), content: f(v.content), excerpt: f(v.excerpt) };
  }

  private yoastKeys(): string[] {
    return this.opts.focusKeyword === false
      ? YOAST_KEYS.filter((k) => k !== "_yoast_wpseo_focuskw")
      : YOAST_KEYS;
  }

  /** Maps a REST request body onto post fields. Unknown meta keys are dropped like WordPress does. */
  private fields(b: Record<string, unknown>, current?: Record<string, string>): Partial<MockPost> {
    const out: Partial<MockPost> = {};
    for (const k of ["title", "content", "excerpt", "slug", "status"] as const) {
      if (typeof b[k] === "string") out[k] = b[k] as string;
    }
    if (Array.isArray(b.categories)) out.categories = b.categories as number[];
    if (Array.isArray(b.tags)) out.tags = b.tags as number[];
    if (typeof b.featured_media === "number") out.featuredMedia = b.featured_media;
    if (typeof b.meta === "object" && b.meta !== null && this.opts.yoast) {
      // Like WordPress, only the keys in the request change; the others stay.
      const existing = { ...(current ?? {}) };
      for (const [k, v] of Object.entries(b.meta)) {
        if (this.yoastKeys().includes(k) && typeof v === "string") existing[k] = v;
      }
      out.meta = existing;
    }
    return out;
  }

  private listPosts(
    q: Record<string, string>,
    respond: (status: number, data: unknown, headers?: Record<string, string>) => void,
  ): void {
    const authenticated = true;
    const wanted = (q.status ?? "publish").split(",");
    let list = [...this.posts.values()].filter((p) => {
      if (!authenticated && p.status !== "publish") return false;
      if (wanted.includes("any")) return p.status !== "trash";
      return wanted.includes(p.status);
    });
    if (q.slug) list = list.filter((p) => p.slug === q.slug);
    if (q.include) {
      const ids = q.include.split(",").map(Number);
      list = list.filter((p) => ids.includes(p.id));
    }
    if (q.search) {
      const s = q.search.toLowerCase();
      list = list.filter((p) => `${p.title} ${p.excerpt} ${p.content}`.toLowerCase().includes(s));
    }
    if (q.modified_after) {
      const after = Date.parse(`${q.modified_after.replace(/Z$/, "")}Z`);
      list = list.filter((p) => Date.parse(`${p.modified}Z`) > after);
    }
    // WordPress sorts by date, newest first, unless asked otherwise.
    const compare = (a: MockPost, b: MockPost) =>
      (q.orderby === "id"
        ? 0
        : q.orderby === "modified"
          ? a.modified.localeCompare(b.modified)
          : a.date.localeCompare(b.date)) || a.id - b.id;
    list.sort((a, b) => (q.order === "asc" ? compare(a, b) : compare(b, a)));
    const perPage = Math.min(100, Number(q.per_page ?? 10));
    const page = Number(q.page ?? 1);
    const totalPages = Math.ceil(list.length / perPage);
    // `offset` replaces `page`, also in the check for a page past the end.
    const start = q.offset !== undefined ? Number(q.offset) : (page - 1) * perPage;
    if (q.offset === undefined && page > 1 && page > totalPages) {
      respond(400, {
        code: "rest_post_invalid_page_number",
        message: "The page number requested is larger than the number of pages available.",
      });
      return;
    }
    const slice = list.slice(start, start + perPage);
    const fields = q._fields?.split(",");
    respond(
      200,
      slice.map((p) => {
        const json = this.postJson(p, q.context ?? "view");
        return fields
          ? Object.fromEntries(Object.entries(json).filter(([k]) => fields.includes(k)))
          : json;
      }),
      { "x-wp-total": String(list.length), "x-wp-totalpages": String(totalPages) },
    );
  }

  private send(
    res: ServerResponse,
    status: number,
    data: unknown,
    headers: Record<string, string> = {},
  ): void {
    res.statusCode = status;
    res.setHeader("content-type", "application/json");
    for (const [k, v] of Object.entries(headers)) {
      if (this.omitTotalHeader && k.startsWith("x-wp-total")) continue;
      res.setHeader(k, v);
    }
    res.end(JSON.stringify(data));
  }
}
