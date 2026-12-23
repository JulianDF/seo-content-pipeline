import type { ConnectionStatus } from "@scp/shared";
import { type ReactNode, useCallback, useState } from "react";
import { z } from "zod";
import { ApiError } from "../../api/client.js";
import { errorField, errorMessage } from "../../api/errors.js";
import { useCurrentUser } from "../../auth/auth.js";
import { formatDateTime, formatRelative, hasMessage, t } from "../../i18n/t.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { Link } from "../../ui/Link.js";
import { StatusDot } from "../../ui/StatusDot.js";
import { useToast } from "../../ui/Toast.js";
import s from "./common.module.css";

export function useIsAdmin(): boolean {
  return useCurrentUser().role === "admin";
}

/** A readable sentence for a failed request, using this page's own wording for known codes. */
export function describeError(err: unknown): string {
  if (err instanceof ApiError) {
    const key = `settings.error.${err.code}`;
    if (hasMessage(key)) return t(key);
    // A failed connection test can list what the account may not do (WordPress).
    const missing = errorField(err, "missing_capabilities", z.array(z.string()));
    if (missing && missing.length > 0) {
      return `${errorMessage(err)} ${t("settings.error.missingCapabilities", { list: missing.join(", ") })}`;
    }
  }
  return errorMessage(err);
}

export type ActionResult<T> = { ok: true; value: T } | { ok: false; error: unknown };

/**
 * Runs one request with a pending flag. Failures show a persistent toast unless `toast: false`
 * (the caller then shows the error inline from the result). Used instead of useMutation for
 * calls that carry secrets, so a key never stays in a mutation's cached variables.
 */
export function useAction() {
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const run = useCallback(
    async <T,>(
      fn: () => Promise<T>,
      opts: { title?: string; toast?: boolean } = {},
    ): Promise<ActionResult<T>> => {
      setPending(true);
      try {
        return { ok: true, value: await fn() };
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return { ok: false, error };
        if (opts.toast !== false) {
          toast.show({
            tone: "danger",
            title: opts.title ?? describeError(error),
            ...(opts.title ? { description: describeError(error) } : {}),
          });
        }
        return { ok: false, error };
      } finally {
        setPending(false);
      }
    },
    [toast],
  );
  return { run, pending };
}

const usd = new Intl.NumberFormat("en", { style: "currency", currency: "USD" });
const usdSmall = new Intl.NumberFormat("en", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});
export function formatUsd(n: number): string {
  return n !== 0 && Math.abs(n) < 1 ? usdSmall.format(n) : usd.format(n);
}

/** The heading and lede of one Settings section. */
export function SectionPage({
  title,
  lede,
  children,
}: {
  title: string;
  lede?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={s.sectionPage}>
      <header className={s.sectionHead}>
        <h2 className={s.sectionTitle}>{title}</h2>
        {lede && <p className={s.lede}>{lede}</p>}
      </header>
      {children}
    </div>
  );
}

/** Where the settings about how the site sounds are edited. */
export function MovedToStyleGuide() {
  return (
    <p className={s.muted}>
      {t("settings.styleGuide.moved")}{" "}
      <Link to="/style-guide">{t("settings.styleGuide.open")}</Link>
    </p>
  );
}

/** A titled group inside a section. */
export function Group({
  title,
  description,
  actions,
  id,
  children,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  id?: string;
  children: ReactNode;
}) {
  return (
    <section className={s.group} aria-labelledby={id ? `${id}-title` : undefined} id={id}>
      <div className={s.groupHead}>
        <div>
          <h3 className={s.groupTitle} id={id ? `${id}-title` : undefined}>
            {title}
          </h3>
          {description && <p className={s.groupDescription}>{description}</p>}
        </div>
        {actions && <div className={s.actions}>{actions}</div>}
      </div>
      {children}
    </section>
  );
}

export function AdminOnly() {
  return (
    <EmptyState title={t("settings.adminOnly.title")}>{t("settings.adminOnly.body")}</EmptyState>
  );
}

const STATUS_TONE = { ok: "success", error: "danger", unknown: "neutral" } as const;

/** Connection state as a word, the last check time and the last error. */
export function ConnectionStatusLine({
  status,
  lastCheckedAt,
  lastError,
}: {
  status: ConnectionStatus;
  lastCheckedAt: string | null;
  lastError: string | null;
}) {
  const word =
    status === "ok"
      ? t("settings.connection.ok")
      : status === "error"
        ? t("settings.connection.error")
        : t("settings.connection.unknown");
  return (
    <div className={s.statusLine}>
      <StatusDot tone={STATUS_TONE[status]} hollow={status === "unknown"}>
        {word}
      </StatusDot>
      {lastCheckedAt && (
        <span className={s.muted} title={formatDateTime(lastCheckedAt)}>
          {t("settings.connection.checked", { time: formatRelative(lastCheckedAt) })}
        </span>
      )}
      {status === "error" && lastError && <span className={s.muted}>{lastError}</span>}
    </div>
  );
}

/** Loading placeholder for a section. */
export function SectionLoading({ children }: { children: ReactNode }) {
  return (
    <div className={s.loading} aria-busy="true">
      <span className="visually-hidden">{t("common.loading")}</span>
      {children}
    </div>
  );
}
