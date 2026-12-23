import type { ResearchPage, ResearchRunReport } from "@scp/shared/playbook";
import type { ReactNode } from "react";
import { type MessageKey, t } from "../../i18n/t.js";
import { Link } from "../../ui/Link.js";
import s from "./Versions.module.css";

function Page({ url, title }: { url: string; title?: string | undefined }) {
  return (
    <Link to={url} external>
      {title || url}
    </Link>
  );
}

/** One heading with its list; nothing when the list is empty. */
function Entry<T>({
  label,
  items,
  children,
}: {
  label: MessageKey;
  items: readonly T[];
  children: (item: T) => ReactNode;
}) {
  if (items.length === 0) return null;
  return (
    <>
      <dt>
        {t(label)} ({items.length})
      </dt>
      <dd>
        <ul className={s.pageList}>
          {items.map((item, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a stored report never changes
            <li key={i}>{children(item)}</li>
          ))}
        </ul>
      </dd>
    </>
  );
}

function pageLine(p: ResearchPage): string {
  const parts = [t(`playbook.research.status.${p.status}` as MessageKey)];
  if (p.error) parts.push(p.error);
  if (p.failed_runs > 1) parts.push(t("playbook.research.failedRuns", { count: p.failed_runs }));
  if (p.note) parts.push(p.note);
  return parts.join(" ");
}

/** What a research run read, found and proposed, as definition-list entries (inside a <dl>). */
export function RunReportEntries({ report: r }: { report: ResearchRunReport }) {
  const titles = new Map(r.pages.map((p) => [p.url, p.title]));
  const page = (url: string) => <Page url={url} title={titles.get(url)} />;
  return (
    <>
      <Entry label="playbook.report.failed" items={r.pages.filter((p) => p.status === "failed")}>
        {(p) => (
          <>
            {page(p.url)}: {pageLine(p)}
          </>
        )}
      </Entry>
      <Entry label="playbook.report.unsupported" items={r.checks.filter((c) => !c.supported)}>
        {(c) => (
          <>
            {c.title}: {c.reason} ({page(c.url)})
          </>
        )}
      </Entry>
      <Entry label="playbook.report.proposed" items={r.proposed}>
        {(p) => (
          <>
            {t(`playbook.report.action.${p.action}` as MessageKey)}: {p.title}
            {p.fields.length > 0 && ` (${p.fields.join(", ")})`}. {p.reason} ({page(p.url)})
          </>
        )}
      </Entry>
      <Entry label="playbook.report.suggestions" items={r.suggestions}>
        {(x) => (
          <>
            {x.title}: {x.finding} {x.why_not_changed} ({page(x.url)})
          </>
        )}
      </Entry>
      <Entry label="playbook.report.dropped" items={r.dropped}>
        {(d) => (
          <>
            {d.key}: {d.reason} ({page(d.url)})
          </>
        )}
      </Entry>
      <Entry label="playbook.report.supported" items={r.checks.filter((c) => c.supported)}>
        {(c) => (
          <>
            {c.title}: &ldquo;{c.quote}&rdquo; ({page(c.url)})
          </>
        )}
      </Entry>
      <Entry label="playbook.report.pages" items={r.pages.filter((p) => p.status !== "failed")}>
        {(p) => (
          <>
            {page(p.url)}: {pageLine(p)}
          </>
        )}
      </Entry>
      <dt>{t("playbook.report.rules")}</dt>
      <dd>{t("playbook.report.ruleCount", { count: r.active_rules, max: r.max_rules })}</dd>
    </>
  );
}

/** A run report behind a disclosure. */
export function RunReportDetails({ report }: { report: ResearchRunReport }) {
  return (
    <details className={s.details}>
      <summary>{t("playbook.proposals.runReport")}</summary>
      <dl className={s.detailList}>
        <RunReportEntries report={report} />
      </dl>
    </details>
  );
}
