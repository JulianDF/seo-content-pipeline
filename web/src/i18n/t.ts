import { type MessageKey, messages } from "./messages.js";

export type { MessageKey };
export type MessageVars = Record<string, string | number>;

/** Interface language. Article content sets its own language with <ContentScope>. */
export const UI_LOCALE = "en";

/** Looks up an interface string and fills {placeholders}. Unknown placeholders stay visible. */
export function t(key: MessageKey, vars?: MessageVars): string {
  const template: string = messages[key];
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const v = vars[name];
    return v === undefined ? match : typeof v === "number" ? formatNumber(v) : v;
  });
}

/** True when a key exists, for dynamic keys such as "apiError.<code>". */
export function hasMessage(key: string): key is MessageKey {
  return Object.hasOwn(messages, key);
}

const numberFormat = new Intl.NumberFormat(UI_LOCALE);
export function formatNumber(n: number): string {
  return numberFormat.format(n);
}

const relative = new Intl.RelativeTimeFormat(UI_LOCALE, { numeric: "auto" });
/** "3 minutes ago", "yesterday". Falls back to "just now" under ten seconds. */
export function formatRelative(date: Date | string, now = Date.now()): string {
  const d = typeof date === "string" ? new Date(date) : date;
  const s = Math.round((d.getTime() - now) / 1000);
  const abs = Math.abs(s);
  if (abs < 10) return t("time.justNow");
  if (abs < 60) return relative.format(s, "second");
  if (abs < 3600) return relative.format(Math.round(s / 60), "minute");
  if (abs < 86400) return relative.format(Math.round(s / 3600), "hour");
  return relative.format(Math.round(s / 86400), "day");
}

const dateTime = new Intl.DateTimeFormat(UI_LOCALE, { dateStyle: "medium", timeStyle: "short" });
const dateOnly = new Intl.DateTimeFormat(UI_LOCALE, { dateStyle: "medium" });
export function formatDateTime(date: Date | string): string {
  return dateTime.format(typeof date === "string" ? new Date(date) : date);
}
const calendarDay = new Intl.DateTimeFormat(UI_LOCALE, { dateStyle: "medium", timeZone: "UTC" });
/**
 * A day without a time ("2026-12-01") is that day in every time zone. A timestamp is shown as the
 * day it was here.
 */
export function formatDate(date: Date | string): string {
  if (typeof date !== "string") return dateOnly.format(date);
  // Such a string is read as midnight UTC, so it is also formatted in UTC.
  const format = /^\d{4}-\d{2}-\d{2}$/.test(date) ? calendarDay : dateOnly;
  return format.format(new Date(date));
}

/** "1:05" or "1:02:05" for elapsed seconds. */
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** "12 KB", "1.5 MB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}
