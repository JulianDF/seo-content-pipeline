import type { z } from "zod";

/**
 * Error thrown by every API call. `status` is the HTTP status (0 for network failures),
 * `code` is the server's `{ error }` code (or "http_<status>"), `message` is the server's
 * optional human message.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly serverMessage: string | undefined;
  /**
   * The whole parsed error body (for example `current_revision`, `rule_keys`, `job_id`,
   * `articles`, `limit`). Empty when the body was not a JSON object. Read a field with
   * `errorField(err, "rule_keys", schema)` from `errors.ts`.
   */
  readonly body: Readonly<Record<string, unknown>>;
  /** Fields the server named in an `invalid_request` answer. Empty otherwise. */
  readonly issues: readonly ApiIssue[];
  constructor(
    status: number,
    code: string,
    serverMessage?: string,
    body: Readonly<Record<string, unknown>> = {},
  ) {
    super(serverMessage ?? code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.serverMessage = serverMessage;
    this.body = body;
    this.issues = issuesFromBody(body);
  }
}

export type ApiIssue = { path: string; message: string };

/** The `issues` of an `invalid_request` body: the fields the server did not accept. */
export function issuesFromBody(body: Readonly<Record<string, unknown>>): ApiIssue[] {
  const raw = body.issues;
  if (!Array.isArray(raw)) return [];
  const out: ApiIssue[] = [];
  for (const item of raw) {
    if (item && typeof item === "object" && "message" in item && typeof item.message === "string") {
      const path = "path" in item && typeof item.path === "string" ? item.path : "";
      out.push({ path, message: item.message });
    }
  }
  return out;
}

let onUnauthenticated: (() => void) | undefined;
/** Registered by the auth layer: runs when any call other than login returns 401. */
export function setUnauthenticatedHandler(fn: (() => void) | undefined): void {
  onUnauthenticated = fn;
}

export type Query = Record<string, string | number | boolean | null | undefined>;
type RequestOptions = { query?: Query; signal?: AbortSignal };

function withQuery(path: string, query?: Query): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  }
  const qs = params.toString();
  return qs ? `${path}${path.includes("?") ? "&" : "?"}${qs}` : path;
}

async function send(
  method: string,
  path: string,
  body: BodyInit | undefined,
  json: boolean,
  opts: RequestOptions = {},
): Promise<Response> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (json) headers["Content-Type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(withQuery(path, opts.query), {
      method,
      credentials: "same-origin",
      headers,
      body,
      signal: opts.signal ?? null,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError(0, "network_error");
  }
  if (!res.ok) {
    let code = `http_${res.status}`;
    let message: string | undefined;
    let body: Record<string, unknown> = {};
    try {
      const data: unknown = await res.json();
      if (data && typeof data === "object" && !Array.isArray(data)) {
        body = data as Record<string, unknown>;
      }
      if (data && typeof data === "object") {
        if ("error" in data && typeof data.error === "string") code = data.error;
        if ("message" in data && typeof data.message === "string") message = data.message;
      }
    } catch {
      // Non-JSON error body: keep the status based code.
    }
    if (res.status === 401 && path !== "/api/auth/login") onUnauthenticated?.();
    throw new ApiError(res.status, code, message, body);
  }
  return res;
}

async function parse<T>(res: Response, schema: z.ZodType<T>): Promise<T> {
  if (res.status === 204) return schema.parse(undefined);
  return schema.parse(await res.json());
}

/**
 * Typed JSON client. Every response is parsed with a zod schema from @scp/shared, so a
 * mismatch between server and client fails loudly. Methods without a schema expect no body.
 * State-changing requests always send JSON (the server's CSRF check requires it).
 */
export const api = {
  get<T>(path: string, schema: z.ZodType<T>, opts?: RequestOptions): Promise<T> {
    return send("GET", path, undefined, false, opts).then((r) => parse(r, schema));
  },
  post<T>(path: string, body: unknown, schema: z.ZodType<T>, opts?: RequestOptions): Promise<T> {
    return send("POST", path, JSON.stringify(body ?? {}), true, opts).then((r) => parse(r, schema));
  },
  put<T>(path: string, body: unknown, schema: z.ZodType<T>, opts?: RequestOptions): Promise<T> {
    return send("PUT", path, JSON.stringify(body ?? {}), true, opts).then((r) => parse(r, schema));
  },
  patch<T>(path: string, body: unknown, schema: z.ZodType<T>, opts?: RequestOptions): Promise<T> {
    return send("PATCH", path, JSON.stringify(body ?? {}), true, opts).then((r) =>
      parse(r, schema),
    );
  },
  /** POST, PUT, PATCH or DELETE where the response body is ignored (204 or anything). Always sends JSON (`{}` when there is no body), which the server's CSRF check requires. */
  async send(
    method: "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
    opts?: RequestOptions,
  ): Promise<void> {
    await send(method, path, JSON.stringify(body ?? {}), true, opts);
  },
  /**
   * Multipart upload. Text fields are appended before the file (the server reads fields that
   * come before it). The browser sets the multipart content type.
   */
  upload<T>(
    path: string,
    file: File | Blob,
    schema: z.ZodType<T>,
    opts: RequestOptions & { fields?: Record<string, string>; fileName?: string } = {},
  ): Promise<T> {
    const form = new FormData();
    for (const [k, v] of Object.entries(opts.fields ?? {})) form.append(k, v);
    form.append("file", file, opts.fileName ?? (file instanceof File ? file.name : "upload"));
    return send("POST", path, form, false, opts).then((r) => parse(r, schema));
  },
};
