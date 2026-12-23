const TRACKING_PARAM =
  /^(utm_.*|gclid|dclid|fbclid|msclkid|yclid|mc_cid|mc_eid|igshid|_ga|_gl|ref_src)$/i;

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * A comparison key for a page address: lower-case host, no scheme (http and https are the same
 * page), no fragment, no tracking parameters, no trailing slash, percent-escapes decoded.
 * Returns null for anything that is not an http or https address.
 */
export function normalizePageUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.host.toLowerCase();
  let path = safeDecode(u.pathname);
  if (path.length > 1) path = path.replace(/\/+$/, "");
  const params = [...u.searchParams.entries()]
    .filter(([k]) => !TRACKING_PARAM.test(k))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const query = params.length > 0 ? `?${params.map(([k, v]) => `${k}=${v}`).join("&")}` : "";
  return `${host}${path === "" ? "/" : path}${query}`;
}

export type PostIndex = Map<string, string>;

/** Maps normalised post addresses to post ids. */
export function buildPostIndex(posts: readonly { id: string; url: string }[]): PostIndex {
  const index: PostIndex = new Map();
  for (const p of posts) {
    const key = normalizePageUrl(p.url);
    if (key) index.set(key, p.id);
  }
  return index;
}

export function matchPostId(index: PostIndex, pageUrl: string): string | null {
  const key = normalizePageUrl(pageUrl);
  return key ? (index.get(key) ?? null) : null;
}

/** Unicode-aware comparison form of a keyword or query. */
export function normalizeKeyword(text: string): string {
  return text
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}
