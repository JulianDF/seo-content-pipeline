/** UTC date helpers on YYYY-MM-DD strings. */

export function utcDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

const PACIFIC = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * The calendar date (YYYY-MM-DD) of an instant in Pacific Time, which is how Search Console
 * dates its data. A push at 03:00 UTC belongs to the previous Pacific day.
 */
export function pacificDate(d: Date): string {
  return PACIFIC.format(d);
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return utcDate(d);
}

/** Whole days from `a` to `b` (positive when b is later). */
export function diffDays(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export function subtractMonths(date: string, months: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - months);
  return utcDate(d);
}

export function isIsoDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && utcDate(d) === v;
}

/** Inclusive date ranges of at most `size` days covering [start, end]. */
export function splitRange(
  start: string,
  end: string,
  size: number,
): { start: string; end: string }[] {
  const out: { start: string; end: string }[] = [];
  let s = start;
  while (s <= end) {
    const e = addDays(s, size - 1);
    out.push({ start: s, end: e < end ? e : end });
    s = addDays(s, size);
  }
  return out;
}
