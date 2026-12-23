/** URL helpers for the writer: comparing links and ranking site posts by shared words. */

/** A comparable form of a URL: lower-case host without "www.", no fragment, no trailing slash. */
export function normalizeUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const path = u.pathname.replace(/\/+$/, "");
  return `${host}${u.port ? `:${u.port}` : ""}${path}${u.search}`;
}

/** Lower-cased word tokens (Intl.Segmenter). Short ASCII words are skipped as noise. */
export function wordSet(text: string, locale: string): Set<string> {
  let seg: Intl.Segmenter;
  try {
    seg = new Intl.Segmenter(locale, { granularity: "word" });
  } catch {
    seg = new Intl.Segmenter("en", { granularity: "word" });
  }
  const out = new Set<string>();
  for (const s of seg.segment(text.toLocaleLowerCase(locale))) {
    if (!s.isWordLike) continue;
    if (/^[a-z0-9]+$/.test(s.segment) && s.segment.length < 3) continue;
    out.add(s.segment);
  }
  return out;
}

/** Share of the query's tokens found in the document. */
export function overlap(query: ReadonlySet<string>, doc: ReadonlySet<string>): number {
  if (query.size === 0) return 0;
  let n = 0;
  for (const t of query) if (doc.has(t)) n += 1;
  return n / query.size;
}

/** Posts scoring below this share of the best post's score are left out. */
const MIN_SHARE_OF_BEST = 0.2;

/**
 * Posts ranked by the words they share with a query, for internal link candidates when
 * embeddings are not available. Each post is compared by its title and its text. Words are
 * weighted by how rare they are across the posts, so a word most posts use ("how", "garden")
 * counts for little and a title word counts double. Posts far below the best match are left out.
 */
export function rankPostsByWords<P extends { title: string; contentText?: string | null }>(
  query: string,
  posts: readonly P[],
  locale: string,
): P[] {
  const want = wordSet(query, locale);
  if (want.size === 0 || posts.length === 0) return [];
  const docs = posts.map((p) => ({
    p,
    title: wordSet(p.title, locale),
    body: wordSet(p.contentText ?? "", locale),
  }));
  const df = new Map<string, number>();
  for (const d of docs) {
    for (const w of new Set([...d.title, ...d.body])) df.set(w, (df.get(w) ?? 0) + 1);
  }
  const n = docs.length;
  const idf = (w: string) => Math.log((n + 1) / ((df.get(w) ?? 0) + 0.5));
  const scored = docs
    .map((d) => {
      let score = 0;
      for (const w of want) {
        const weight = idf(w);
        if (weight <= 0) continue;
        if (d.title.has(w)) score += 2 * weight;
        else if (d.body.has(w)) score += weight;
      }
      return { p: d.p, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  // A post that only shares a few common words with the query is noise next to a real match.
  const floor = (scored[0]?.score ?? 0) * MIN_SHARE_OF_BEST;
  return scored.filter((x) => x.score >= floor).map((x) => x.p);
}
