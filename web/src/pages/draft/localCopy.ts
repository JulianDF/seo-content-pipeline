/**
 * A local copy of unsaved edits in localStorage, keyed by article and the revision the edits
 * were made on. Written on every change that is not yet saved, removed after a save. After a
 * crash or reload the page offers to restore it.
 */

const PREFIX = "scp.draft.";

/** Everything the editor can change. Text, title and excerpt are saved with PUT /content; the rest with PATCH. */
export type DraftFields = {
  html: string;
  title: string;
  meta_title: string;
  meta_description: string;
  slug: string;
  excerpt: string;
  target_keyword: string;
  secondary_keywords: string[];
  categories: string[];
  tags: string[];
  /** Null when no length is asked for. */
  target_word_count: number | null;
};

export const TEXT_FIELDS = ["html", "title", "excerpt"] as const;
export const DETAIL_FIELDS = [
  "meta_title",
  "meta_description",
  "slug",
  "target_keyword",
  "secondary_keywords",
  "categories",
  "tags",
  "target_word_count",
] as const;

/** Value equality of two fields objects (lists compare by content). */
export function sameFields(a: DraftFields, b: DraftFields): boolean {
  return (
    a.html === b.html &&
    a.title === b.title &&
    a.excerpt === b.excerpt &&
    a.meta_title === b.meta_title &&
    a.meta_description === b.meta_description &&
    a.slug === b.slug &&
    a.target_keyword === b.target_keyword &&
    a.target_word_count === b.target_word_count &&
    sameList(a.secondary_keywords, b.secondary_keywords) &&
    sameList(a.categories, b.categories) &&
    sameList(a.tags, b.tags)
  );
}

export function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** A copy saved before the details moved into the fields has none of the detail lists. */
export type LocalCopy = Pick<
  DraftFields,
  "html" | "title" | "meta_title" | "meta_description" | "slug" | "excerpt"
> &
  Partial<
    Pick<
      DraftFields,
      "target_keyword" | "secondary_keywords" | "categories" | "tags" | "target_word_count"
    >
  > & { revision: number; saved_at: string };

const keyOf = (articleId: string, revision: number) => `${PREFIX}${articleId}.${revision}`;

export function writeLocalCopy(articleId: string, revision: number, fields: DraftFields): void {
  try {
    clearLocalCopies(articleId);
    const copy: LocalCopy = { ...fields, revision, saved_at: new Date().toISOString() };
    localStorage.setItem(keyOf(articleId, revision), JSON.stringify(copy));
  } catch {
    // Storage full or unavailable: the server copy is the only one.
  }
}

/** Removes every local copy of the article. */
export function clearLocalCopies(articleId: string): void {
  try {
    const prefix = `${PREFIX}${articleId}.`;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(prefix)) localStorage.removeItem(k);
    }
  } catch {
    // Ignore.
  }
}

/** The newest local copy of the article, if any. */
export function readLocalCopy(articleId: string): LocalCopy | null {
  try {
    const prefix = `${PREFIX}${articleId}.`;
    let best: LocalCopy | null = null;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(prefix)) continue;
      const raw = localStorage.getItem(k);
      if (!raw) continue;
      const v = JSON.parse(raw) as Partial<LocalCopy>;
      if (typeof v.html !== "string" || typeof v.revision !== "number") continue;
      const copy: LocalCopy = {
        html: v.html,
        title: v.title ?? "",
        meta_title: v.meta_title ?? "",
        meta_description: v.meta_description ?? "",
        slug: v.slug ?? "",
        excerpt: v.excerpt ?? "",
        ...(typeof v.target_keyword === "string" ? { target_keyword: v.target_keyword } : {}),
        ...(Array.isArray(v.secondary_keywords)
          ? { secondary_keywords: v.secondary_keywords }
          : {}),
        ...(Array.isArray(v.categories) ? { categories: v.categories } : {}),
        ...(Array.isArray(v.tags) ? { tags: v.tags } : {}),
        ...(typeof v.target_word_count === "number" || v.target_word_count === null
          ? { target_word_count: v.target_word_count }
          : {}),
        revision: v.revision,
        saved_at: v.saved_at ?? new Date(0).toISOString(),
      };
      if (!best || copy.saved_at > best.saved_at) best = copy;
    }
    return best;
  } catch {
    return null;
  }
}
