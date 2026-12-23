/**
 * Tells the site's own links from external ones. The site's own hosts come from every address
 * the app knows for it: the site profile URL, the connected WordPress base URL and the origins
 * of synced posts. A relative link (no scheme and no host) is always internal.
 */

/** The lower-case host of an http(s) URL without "www.", or null. */
export function webHostOf(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** The set of hosts of the given addresses. Empty and invalid entries are skipped. */
export function ownHostsOf(
  urls: ReadonlyArray<string | null | undefined> | string | null | undefined,
): Set<string> {
  const list = typeof urls === "string" || urls == null ? [urls] : urls;
  const out = new Set<string>();
  for (const u of list) {
    if (!u) continue;
    const h = webHostOf(u);
    if (h !== null) out.add(h);
  }
  return out;
}

/**
 * A link written without a scheme or host: "/guide", "guide/page", "../x", "?a=1". Fragment-only
 * links, mailto, tel and other schemes are not page links and are not relative links.
 */
export function isRelativeHref(href: string): boolean {
  const h = href.trim();
  if (h === "" || h.startsWith("#")) return false;
  if (h.startsWith("//")) return false;
  return !/^[a-z][a-z0-9+.-]*:/i.test(h);
}

/** True when the link points at the site itself: a relative link or a link on an own host. */
export function isOwnLink(href: string, hosts: ReadonlySet<string>): boolean {
  if (isRelativeHref(href)) return true;
  const h = webHostOf(href.startsWith("//") ? `https:${href}` : href);
  return h !== null && hosts.has(h);
}

/** True when the link is an http(s) link that is not on an own host. */
export function isExternalLink(href: string, hosts: ReadonlySet<string>): boolean {
  const h = webHostOf(href.startsWith("//") ? `https:${href}` : href);
  return h !== null && !hosts.has(h);
}
