import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import ipaddr from "ipaddr.js";

/**
 * Outbound fetch of a user- or model-supplied URL, with SSRF protection. Mandatory for every
 * such fetch. The address that passes the check is the address that is connected to.
 */

export type FetchErrorCode =
  | "invalid_url"
  | "scheme_not_allowed"
  | "blocked_host"
  | "blocked_address"
  | "dns_failed"
  | "too_many_redirects"
  | "bad_redirect"
  | "timeout"
  | "too_large"
  | "unsupported_content_type"
  | "unsupported_encoding"
  | "network_error";

export class FetchError extends Error {
  constructor(
    readonly code: FetchErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "FetchError";
  }
}

export type ResolvedAddress = { address: string; family: 4 | 6 };
export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

export type RawResponse = {
  status: number;
  /** Lower-case header names. */
  headers: Record<string, string>;
  body: AsyncIterable<Uint8Array>;
  destroy(): void;
};

export type RawRequest = {
  url: URL;
  /** The checked address to connect to. Do not resolve the host name again. */
  address: ResolvedAddress;
  headers: Record<string, string>;
  signal: AbortSignal;
};
export type RequestFn = (req: RawRequest) => Promise<RawResponse>;

export type FetchOptions = {
  timeoutMs?: number;
  maxBytes?: number;
  /** Accepted content types: "text/" style prefixes (ending in "/") or exact types. */
  accept?: readonly string[];
  /** Replace DNS (tests). */
  resolver?: Resolver;
  /** Replace the network call (tests). Receives the checked address. */
  request?: RequestFn;
};

export type FetchedPage = {
  url: string;
  status: number;
  contentType: string;
  /** Lower-case header names. */
  headers: Record<string, string>;
  text: string;
};

export const ACCEPT_HTML: readonly string[] = ["text/html", "application/xhtml+xml"];
export const ACCEPT_TEXT: readonly string[] = ["text/", "application/xhtml+xml"];
export const ACCEPT_FEEDS: readonly string[] = [
  "text/",
  "application/xml",
  "application/rss+xml",
  "application/atom+xml",
  "application/json",
];

const MAX_REDIRECTS = 3;
const USER_AGENT = "Mozilla/5.0 (compatible; ContentPipelineFetcher/1.0)";
/** The only IPv6 block with public addresses. ipaddr.js calls the unassigned rest unicast too. */
const PUBLIC_IPV6: [ipaddr.IPv6, number] = [ipaddr.IPv6.parse("2000::"), 3];
const BLOCKED_HOSTNAMES = new Set(["localhost", "metadata.google.internal", "metadata"]);
const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".localdomain", ".home.arpa"];
/** Addresses inside a cloud provider. Most are in a blocked range too; the Azure one is not. */
const METADATA_ADDRESSES = new Set([
  "169.254.169.254",
  "169.254.170.2",
  "100.100.100.200",
  "192.0.0.192",
  "168.63.129.16",
  "fd00:ec2::254",
]);

/** Why an address is not allowed, or null when it is a normal public unicast address. */
export function blockedReason(address: string): string | null {
  let parsed: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    parsed = ipaddr.parse(address);
  } catch {
    return "not an IP address";
  }
  if (parsed.kind() === "ipv6" && (parsed as ipaddr.IPv6).isIPv4MappedAddress()) {
    parsed = (parsed as ipaddr.IPv6).toIPv4Address();
  }
  const normal = parsed.toNormalizedString();
  if (METADATA_ADDRESSES.has(normal) || METADATA_ADDRESSES.has(parsed.toString())) {
    return "cloud metadata address";
  }
  // ::/96 (deprecated IPv4-compatible addresses such as ::7f00:1) is never a public host.
  if (parsed.kind() === "ipv6" && (parsed as ipaddr.IPv6).parts.slice(0, 6).every((p) => p === 0)) {
    return "ipv4-compatible (::/96)";
  }
  const range = parsed.range();
  if (range !== "unicast") return range;
  if (parsed.kind() === "ipv6" && !(parsed as ipaddr.IPv6).match(PUBLIC_IPV6)) return "unassigned";
  return null;
}

export const defaultResolver: Resolver = async (hostname) => {
  const records = await dnsLookup(hostname, { all: true, verbatim: true });
  return records.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
};

/** Real network call. Connects to the given address and keeps the host name for Host and TLS. */
export const nodeRequest: RequestFn = ({ url, address, headers, signal }) =>
  new Promise<RawResponse>((resolve, reject) => {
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
        method: "GET",
        headers,
        lookup,
        signal,
        agent: false,
      },
      (res) => {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          if (typeof v === "string") out[k] = v;
          else if (Array.isArray(v)) out[k] = v.join(", ");
        }
        resolve({
          status: res.statusCode ?? 0,
          headers: out,
          body: res,
          destroy: () => res.destroy(),
        });
      },
    );
    req.on("error", reject);
    req.end();
  });

function stripBrackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function checkHostname(host: string): void {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (BLOCKED_HOSTNAMES.has(h) || BLOCKED_SUFFIXES.some((s) => h.endsWith(s))) {
    throw new FetchError("blocked_host", "This host name is not allowed.");
  }
}

async function resolveChecked(url: URL, resolver: Resolver): Promise<ResolvedAddress> {
  const host = stripBrackets(url.hostname);
  checkHostname(host);
  let addresses: ResolvedAddress[];
  if (ipaddr.isValid(host)) {
    addresses = [{ address: host, family: host.includes(":") ? 6 : 4 }];
  } else {
    try {
      addresses = await resolver(host);
    } catch {
      throw new FetchError("dns_failed", "The host name could not be resolved.");
    }
  }
  if (addresses.length === 0) throw new FetchError("dns_failed", "The host name has no address.");
  // Every address must be public, so a mixed answer cannot be used to reach an internal one.
  for (const a of addresses) {
    if (blockedReason(a.address) !== null) {
      throw new FetchError("blocked_address", "This address is not allowed.");
    }
  }
  return addresses[0] as ResolvedAddress;
}

function parseUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchError("invalid_url", "The URL is not valid.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new FetchError("scheme_not_allowed", "Only http and https URLs are allowed.");
  }
  if (url.username || url.password) {
    throw new FetchError("invalid_url", "URLs with credentials are not allowed.");
  }
  return url;
}

function acceptsType(accept: readonly string[], contentType: string): boolean {
  const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (type === "") return false;
  return accept.some((a) => (a.endsWith("/") ? type.startsWith(a) : type === a));
}

function decode(bytes: Buffer, contentType: string): string {
  const label = /charset\s*=\s*"?([\w-]+)"?/i.exec(contentType)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

async function readCapped(body: AsyncIterable<Uint8Array>, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of body) {
    total += chunk.byteLength;
    if (total > max) throw new FetchError("too_large", "The response is larger than the limit.");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * Fetches a public web page as text. Refuses private, loopback, link-local, CGNAT, multicast,
 * unspecified and metadata addresses (IPv4 and IPv6, including IPv4-mapped), re-checks every
 * redirect (at most 3), caps the size while streaming and refuses non-text content.
 */
export async function fetchPublicUrl(
  rawUrl: string,
  opts: FetchOptions = {},
): Promise<FetchedPage> {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const maxBytes = opts.maxBytes ?? 2_000_000;
  const accept = opts.accept ?? ACCEPT_TEXT;
  const resolver = opts.resolver ?? defaultResolver;
  const request = opts.request ?? nodeRequest;
  const signal = AbortSignal.timeout(timeoutMs);

  let url = parseUrl(rawUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const address = await withDeadline(signal, resolveChecked(url, resolver));
    let res: RawResponse;
    try {
      res = await withDeadline(
        signal,
        request({
          url,
          address,
          signal,
          headers: {
            "user-agent": USER_AGENT,
            accept: accept.map((a) => (a.endsWith("/") ? `${a}*` : a)).join(", "),
            "accept-encoding": "identity",
            host: url.host,
          },
        }),
      );
    } catch (err) {
      if (err instanceof FetchError) throw err;
      throw new FetchError("network_error", "The request failed.");
    }
    try {
      const location = res.headers.location;
      if ([301, 302, 303, 307, 308].includes(res.status) && location) {
        res.destroy();
        if (hop === MAX_REDIRECTS) {
          throw new FetchError("too_many_redirects", "Too many redirects.");
        }
        try {
          url = parseUrl(new URL(location, url).toString());
        } catch (err) {
          if (err instanceof FetchError) throw new FetchError("bad_redirect", err.message);
          throw new FetchError("bad_redirect", "The redirect target is not valid.");
        }
        continue;
      }
      const contentType = res.headers["content-type"] ?? "";
      if (!acceptsType(accept, contentType)) {
        throw new FetchError(
          "unsupported_content_type",
          "The response is not a supported text type.",
        );
      }
      const encoding = (res.headers["content-encoding"] ?? "identity").toLowerCase();
      if (encoding !== "identity") {
        throw new FetchError("unsupported_encoding", "The response uses an unsupported encoding.");
      }
      const declared = Number(res.headers["content-length"]);
      if (Number.isFinite(declared) && declared > maxBytes) {
        throw new FetchError("too_large", "The response is larger than the limit.");
      }
      const bytes = await withDeadline(signal, readCapped(res.body, maxBytes));
      return {
        url: url.toString(),
        status: res.status,
        contentType,
        headers: res.headers,
        text: decode(bytes, contentType),
      };
    } finally {
      res.destroy();
    }
  }
  throw new FetchError("too_many_redirects", "Too many redirects.");
}

/** Rejects with a timeout FetchError when the signal fires before the promise settles. */
function withDeadline<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new FetchError("timeout", "The request timed out."));
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}
