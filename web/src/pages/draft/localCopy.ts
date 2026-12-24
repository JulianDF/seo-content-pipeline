/**
 * Local copies of unsaved edits in localStorage. Every editing session writes its own copy (one
 * key per session) on each change that is not yet saved, and removes only that one after a save.
 * A copy left by an earlier session stays until the person restores or discards it.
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

export const DRAFT_FIELDS = [
  "html",
  "title",
  "excerpt",
  "meta_title",
  "meta_description",
  "slug",
  "target_keyword",
  "secondary_keywords",
  "categories",
  "tags",
  "target_word_count",
] as const satisfies readonly (keyof DraftFields)[];
export type DraftField = (typeof DRAFT_FIELDS)[number];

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

const sameValue = (a: DraftFields[DraftField], b: DraftFields[DraftField]) =>
  Array.isArray(a) && Array.isArray(b) ? sameList(a, b) : a === b;

/** Their version with only the fields I changed since `base` put on top. */
export function mergeMine(mine: DraftFields, base: DraftFields, theirs: DraftFields): DraftFields {
  const out = { ...theirs };
  const take = <K extends DraftField>(f: K) => {
    if (!sameValue(mine[f], base[f])) out[f] = mine[f];
  };
  for (const f of DRAFT_FIELDS) take(f);
  return out;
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

/** A stored copy and the storage key it is under. */
export type StoredCopy = LocalCopy & { key: string };

/** The fields in which a copy differs from the server's. A field an older copy lacks is skipped. */
export function differingFields(
  copy: LocalCopy | DraftFields,
  server: LocalCopy | DraftFields,
): DraftField[] {
  return DRAFT_FIELDS.filter((f) => {
    const mine = copy[f];
    const theirs = server[f];
    if (mine === undefined || theirs === undefined) return false;
    // The server trims the title.
    if (f === "title") return String(mine).trim() !== String(theirs).trim();
    return !sameValue(mine, theirs);
  });
}

/** True when both sides changed the same field since `base`, to different values. */
export function clashes(mine: DraftFields, base: DraftFields, theirs: DraftFields): boolean {
  const changedByThem = differingFields(theirs, base);
  const different = differingFields(mine, theirs);
  return differingFields(mine, base).some(
    (f) => changedByThem.includes(f) && different.includes(f),
  );
}

/** A key for one session's copy. */
export function newCopyKey(articleId: string): string {
  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `${PREFIX}${articleId}.${unique}`;
}

/** Writes one session's copy. False when the browser could not store it. */
export function writeLocalCopy(key: string, revision: number, fields: DraftFields): boolean {
  try {
    const copy: LocalCopy = { ...fields, revision, saved_at: new Date().toISOString() };
    localStorage.setItem(key, JSON.stringify(copy));
    return true;
  } catch {
    // Storage full or unavailable: the server copy is the only one.
    return false;
  }
}

export function removeLocalCopy(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore.
  }
}

function parseCopy(raw: string): LocalCopy | null {
  let v: Partial<LocalCopy>;
  try {
    v = JSON.parse(raw) as Partial<LocalCopy>;
  } catch {
    return null;
  }
  if (typeof v?.html !== "string" || typeof v.revision !== "number") return null;
  return {
    html: v.html,
    title: v.title ?? "",
    meta_title: v.meta_title ?? "",
    meta_description: v.meta_description ?? "",
    slug: v.slug ?? "",
    excerpt: v.excerpt ?? "",
    ...(typeof v.target_keyword === "string" ? { target_keyword: v.target_keyword } : {}),
    ...(Array.isArray(v.secondary_keywords) ? { secondary_keywords: v.secondary_keywords } : {}),
    ...(Array.isArray(v.categories) ? { categories: v.categories } : {}),
    ...(Array.isArray(v.tags) ? { tags: v.tags } : {}),
    ...(typeof v.target_word_count === "number" || v.target_word_count === null
      ? { target_word_count: v.target_word_count }
      : {}),
    revision: v.revision,
    saved_at: v.saved_at ?? new Date(0).toISOString(),
  };
}

/** Every local copy of the article, newest first. */
export function readLocalCopies(articleId: string): StoredCopy[] {
  const out: StoredCopy[] = [];
  try {
    const prefix = `${PREFIX}${articleId}.`;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const copy = parseCopy(localStorage.getItem(key) ?? "");
      if (copy) out.push({ ...copy, key });
    }
  } catch {
    // Storage unavailable: nothing to offer.
  }
  return out.sort((a, b) => (a.saved_at < b.saved_at ? 1 : -1));
}
