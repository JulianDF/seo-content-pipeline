import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import ipaddr from "ipaddr.js";
import nodemailer from "nodemailer";
import {
  blockedReason,
  defaultResolver,
  type RawRequest,
  type RawResponse,
  type ResolvedAddress,
  type Resolver,
} from "../../lib/fetch.js";

/** Network side of the notification channels. Tests replace these through `setDeliveryDeps`. */

export type MailOptions = {
  host: string;
  port: number;
  secure: "starttls" | "tls" | "none";
  auth?: { user: string; pass: string };
};
export type MailMessage = { from: string; to: string[]; subject: string; text: string };
export type MailTransport = { sendMail(message: MailMessage): Promise<unknown> };

export type WebhookRequest = {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
  /** Lets the request go to a private address. Cloud metadata addresses stay blocked. */
  allowPrivate: boolean;
};

export class WebhookError extends Error {
  constructor(
    readonly code: "invalid_url" | "blocked_address" | "dns_failed" | "network_error" | "timeout",
    message: string,
  ) {
    super(message);
    this.name = "WebhookError";
  }
}

export type DeliveryDeps = {
  createTransport: (opts: MailOptions) => MailTransport;
  /** Resolves with the HTTP status. Never follows redirects. */
  postWebhook: (req: WebhookRequest) => Promise<{ status: number }>;
};

export function realCreateTransport(opts: MailOptions): MailTransport {
  return nodemailer.createTransport({
    host: opts.host,
    port: opts.port,
    secure: opts.secure === "tls",
    requireTLS: opts.secure === "starttls",
    ignoreTLS: opts.secure === "none",
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    ...(opts.auth ? { auth: opts.auth } : {}),
  });
}

type PosterOptions = {
  resolver?: Resolver;
  /** Replaces the socket (tests). Receives the checked address. */
  request?: (
    req: RawRequest & { method: "POST"; body: string },
  ) => Promise<Pick<RawResponse, "status" | "destroy">>;
};

const METADATA = "cloud metadata address";

const nodePost: NonNullable<PosterOptions["request"]> = ({ url, address, headers, signal, body }) =>
  new Promise((resolve, reject) => {
    const secure = url.protocol === "https:";
    const lookup: LookupFunction = (_host, options, cb) => {
      if ((options as { all?: boolean }).all) {
        (cb as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [
          { address: address.address, family: address.family },
        ]);
      } else {
        cb(null, address.address, address.family);
      }
    };
    const hostname = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
    const req = (secure ? https : http).request(
      {
        hostname,
        port: url.port || (secure ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: "POST",
        headers: { ...headers, "content-length": String(Buffer.byteLength(body)) },
        lookup,
        signal,
        agent: false,
      },
      (res) => {
        res.resume();
        resolve({ status: res.statusCode ?? 0, destroy: () => res.destroy() });
      },
    );
    req.on("error", reject);
    req.end(body);
  });

const NETWORK_CAUSES: Record<string, string> = {
  ECONNREFUSED: "connection refused",
  ECONNRESET: "connection reset by the receiver",
  EPIPE: "connection closed by the receiver",
  ENOTFOUND: "host name not found (DNS failure)",
  EAI_AGAIN: "host name could not be looked up (DNS failure)",
  ETIMEDOUT: "connection timed out",
  ENETUNREACH: "network unreachable",
  EHOSTUNREACH: "host unreachable",
  CERT_HAS_EXPIRED: "the receiver's certificate has expired",
  DEPTH_ZERO_SELF_SIGNED_CERT: "the receiver's certificate is self-signed",
  SELF_SIGNED_CERT_IN_CHAIN: "the receiver's certificate chain is self-signed",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "the receiver's certificate could not be verified",
  ERR_TLS_CERT_ALTNAME_INVALID: "the receiver's certificate does not match the host name",
};

/** A short, safe reason from a Node network error code. Never the raw error text. */
export function networkCause(err: unknown): string | null {
  const code = typeof err === "object" && err !== null && "code" in err ? String(err.code) : "";
  const aggregated =
    typeof err === "object" && err !== null && "errors" in err && Array.isArray(err.errors)
      ? (err.errors as unknown[]).map(networkCause).find((c) => c !== null)
      : undefined;
  return NETWORK_CAUSES[code] ?? aggregated ?? null;
}

/**
 * POSTs to an admin-supplied URL. By default every resolved address must be public (the same
 * rules as lib/fetch.ts) and the connection is pinned to the checked address. With
 * `allowPrivate` the receiver may be on a private network (for example a service in the same
 * Docker network). The risk: anyone who can change the webhook URL can make the server send
 * requests into that network, so only admins can set it. Cloud metadata addresses stay blocked.
 * Redirects are not followed.
 */
export function createWebhookPoster(
  opts: PosterOptions = {},
): (req: WebhookRequest) => Promise<{ status: number }> {
  const resolver = opts.resolver ?? defaultResolver;
  const request = opts.request ?? nodePost;
  return async (req) => {
    let url: URL;
    try {
      url = new URL(req.url);
    } catch {
      throw new WebhookError("invalid_url", "The webhook URL is not valid.");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new WebhookError("invalid_url", "Only http and https webhook URLs are allowed.");
    }
    if (url.username || url.password) {
      throw new WebhookError("invalid_url", "Webhook URLs with credentials are not allowed.");
    }
    const host =
      url.hostname.startsWith("[") && url.hostname.endsWith("]")
        ? url.hostname.slice(1, -1)
        : url.hostname;
    const signal = AbortSignal.timeout(req.timeoutMs);
    let addresses: ResolvedAddress[];
    if (ipaddr.isValid(host)) {
      addresses = [{ address: host, family: host.includes(":") ? 6 : 4 }];
    } else {
      try {
        addresses = await resolver(host);
      } catch {
        throw new WebhookError("dns_failed", "The webhook host name could not be resolved.");
      }
    }
    const first = addresses[0];
    if (!first) throw new WebhookError("dns_failed", "The webhook host name has no address.");
    for (const a of addresses) {
      const reason = blockedReason(a.address);
      if (reason !== null && !(req.allowPrivate && reason !== METADATA)) {
        throw new WebhookError(
          "blocked_address",
          req.allowPrivate
            ? "The webhook address is not allowed."
            : "The webhook points at a private or reserved address. Enable 'allow private network' on the webhook if the receiver is on your own network.",
        );
      }
    }
    try {
      const res = await request({
        url,
        address: first,
        signal,
        method: "POST",
        body: req.body,
        headers: { ...req.headers, host: url.host },
      });
      res.destroy();
      return { status: res.status };
    } catch (err) {
      if (signal.aborted) throw new WebhookError("timeout", "The webhook timed out.");
      if (err instanceof WebhookError) throw err;
      const cause = networkCause(err);
      throw new WebhookError(
        "network_error",
        cause ? `The webhook request failed: ${cause}.` : "The webhook request failed.",
      );
    }
  };
}

const defaults: DeliveryDeps = {
  createTransport: realCreateTransport,
  postWebhook: createWebhookPoster(),
};
let current: DeliveryDeps = defaults;

export function getDeliveryDeps(): DeliveryDeps {
  return current;
}

/** Tests only. Pass null to restore the real implementations. */
export function setDeliveryDeps(deps: Partial<DeliveryDeps> | null): void {
  current = deps === null ? defaults : { ...defaults, ...deps };
}
