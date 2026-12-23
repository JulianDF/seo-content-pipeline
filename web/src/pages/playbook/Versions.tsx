import { EVIDENCE_LEVELS, type EvidenceLevel } from "@scp/shared";
import { useMemo, useState } from "react";
import { useApiErrorToast } from "../../api/errors.js";
import { formatDate, type MessageKey, t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { Checkbox } from "../../ui/Checkbox.js";
import { ConfirmDialog } from "../../ui/ConfirmDialog.js";
import { DiffText } from "../../ui/DiffText.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { Link } from "../../ui/Link.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { Tag } from "../../ui/Tag.js";
import { useToast } from "../../ui/Toast.js";
import {
  type Snapshot,
  useAllProposals,
  usePlaybookMutations,
  useRecentArticleVersions,
  useVersion,
  useVersionDiff,
  useVersions,
  type VersionSummary,
} from "./api.js";
import { actorLabel, categoryLabel, SOURCE_KEY } from "./lib.js";
import { RunReportEntries } from "./RunReport.js";
import shared from "./shared.module.css";
import s from "./Versions.module.css";

type ChangeSummary = NonNullable<VersionSummary["change_summary"]>;

/** Keys and titles in a short list; the rest is counted. */
function names(list: { key: string; title: string }[], max = 5): string {
  const shown = list.slice(0, max).map((r) => r.title || r.key);
  const more = list.length - shown.length;
  return more > 0
    ? `${shown.join("; ")}; ${t("playbook.versions.summary.more", { count: more })}`
    : shown.join("; ");
}

/** What a version changed, and the report of the research run behind it. */
function ChangeSummaryView({ summary }: { summary: ChangeSummary }) {
  const r = summary.research;
  return (
    <div className={s.summary}>
      <p className={s.fieldBody}>
        {t("playbook.versions.summary.counts", {
          added: summary.added.length,
          changed: summary.changed.length,
          retired: summary.retired.length,
          refreshed: summary.refreshed.length,
        })}{" "}
        {t("playbook.versions.summary.tiers", {
          must: summary.tiers.must,
          should: summary.tiers.should,
          nice: summary.tiers.nice,
        })}
      </p>
      {summary.restored_from !== null && (
        <p className={shared.muted}>
          {t("playbook.versions.summary.restored", { number: summary.restored_from })}
        </p>
      )}
      {(summary.added.length > 0 ||
        summary.changed.length > 0 ||
        summary.retired.length > 0 ||
        r) && (
        <details className={s.details}>
          <summary>{t("playbook.versions.summary.details")}</summary>
          <dl className={s.detailList}>
            {summary.added.length > 0 && (
              <>
                <dt>{t("playbook.versions.added")}</dt>
                <dd>{names(summary.added)}</dd>
              </>
            )}
            {summary.changed.length > 0 && (
              <>
                <dt>{t("playbook.versions.changed")}</dt>
                <dd>{names(summary.changed)}</dd>
              </>
            )}
            {summary.retired.length > 0 && (
              <>
                <dt>{t("playbook.versions.retired")}</dt>
                <dd>{names(summary.retired)}</dd>
              </>
            )}
            {r && <RunReportEntries report={r} />}
          </dl>
        </details>
      )}
    </div>
  );
}

type FieldChange = { field: string; before: unknown; after: unknown };

const TEXT_FIELDS = new Set([
  "title",
  "body",
  "why",
  "applies_to",
  "set_aside_when",
  "person_input",
]);

function LevelTag({ value }: { value: string }) {
  const known = EVIDENCE_LEVELS.includes(value as EvidenceLevel);
  return (
    <Tag tone={value === "contested" ? "warning" : "neutral"}>
      {known ? t(`playbook.evidenceLevel.${value}` as MessageKey) : value}
    </Tag>
  );
}

function Field({ change }: { change: FieldChange }) {
  const label = t(`playbook.versions.field.${change.field}` as MessageKey);
  const { before, after } = change;
  let body: React.ReactNode;
  if (TEXT_FIELDS.has(change.field) && typeof before === "string" && typeof after === "string") {
    body = <DiffText before={before} after={after} className={s.diffText} />;
  } else if (change.field === "evidence_level") {
    body = (
      <p className={s.fieldBody}>
        <LevelTag value={String(before)} /> <span aria-hidden="true">→</span>{" "}
        <LevelTag value={String(after)} />
      </p>
    );
  } else if (change.field === "category") {
    body = (
      <p className={s.fieldBody}>
        {categoryLabel(before as never)} <span aria-hidden="true">→</span>{" "}
        {categoryLabel(after as never)}
      </p>
    );
  } else if (change.field === "tier") {
    body = (
      <p className={s.fieldBody}>
        {t(`playbook.tier.${String(before)}` as MessageKey)} <span aria-hidden="true">→</span>{" "}
        {t(`playbook.tier.${String(after)}` as MessageKey)}
      </p>
    );
  } else if (change.field === "acted_by") {
    body = (
      <p className={s.fieldBody}>
        {actorLabel(before)} <span aria-hidden="true">→</span> {actorLabel(after)}
      </p>
    );
  } else if (change.field === "sources") {
    body = (
      <p className={s.fieldBody}>
        {t("playbook.versions.sourcesChanged", {
          before: Array.isArray(before) ? before.length : 0,
          after: Array.isArray(after) ? after.length : 0,
        })}
      </p>
    );
  } else if (change.field === "evidence") {
    body = <p className={s.fieldBody}>{t("playbook.versions.evidenceChanged")}</p>;
  } else {
    body = (
      <p className={s.fieldBody}>
        {String(before)} <span aria-hidden="true">→</span> {String(after)}
      </p>
    );
  }
  return (
    <div className={s.field}>
      <h5 className={shared.label}>{label}</h5>
      {body}
    </div>
  );
}

function RuleCard({ rule }: { rule: Snapshot }) {
  return (
    <li className={s.diffItem}>
      <p className={s.diffTitle}>
        {rule.title} <span className={shared.mono}>{rule.key}</span>
      </p>
      <p className={s.fieldBody}>{rule.body}</p>
      <div className={shared.row}>
        <LevelTag value={rule.evidence_level} />
        <Tag>{categoryLabel(rule.category)}</Tag>
      </div>
    </li>
  );
}

function WrittenWith({ articles }: { articles: { id: string; title: string }[] }) {
  if (articles.length === 0) {
    return <p className={shared.muted}>{t("playbook.versions.writtenNone")}</p>;
  }
  const shown = articles.slice(0, 3);
  return (
    <p className={shared.muted}>
      {articles.length === 1
        ? t("playbook.versions.written.one")
        : t("playbook.versions.written", { count: articles.length })}{" "}
      {shown.map((a, i) => (
        <span key={a.id}>
          {i > 0 && ", "}
          <Link to={`/drafts/${a.id}`}>{a.title}</Link>
        </span>
      ))}
      {articles.length > shown.length &&
        t("playbook.versions.writtenMore", { count: articles.length - shown.length })}
    </p>
  );
}

function Compare({ from, to }: { from: number; to: number }) {
  const diff = useVersionDiff(from, to);
  const names = useVersion(to);
  const older = useVersion(from);

  const titles = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of older.data?.version.snapshot.rules ?? []) m.set(r.key, r.title);
    for (const r of names.data?.version.snapshot.rules ?? []) m.set(r.key, r.title);
    return m;
  }, [names.data, older.data]);

  if (diff.isPending) {
    return (
      <div className={shared.loading} role="status" aria-label={t("app.loading")}>
        <Skeleton variant="text" lines={4} />
      </div>
    );
  }
  if (diff.isError) {
    return (
      <Banner
        tone="danger"
        action={
          <Button size="sm" onClick={() => void diff.refetch()}>
            {t("playbook.retry")}
          </Button>
        }
      >
        {t("playbook.versions.diffFailed")}
      </Banner>
    );
  }

  const d = diff.data.diff;
  const retiredNow = d.changed.filter((c) =>
    c.fields.some((f) => f.field === "status" && f.after === "retired"),
  );
  const revived = d.changed.filter((c) =>
    c.fields.some((f) => f.field === "status" && f.after === "active"),
  );
  const changed = d.changed.filter((c) => !retiredNow.includes(c) && !revived.includes(c));
  const added = [...d.added, ...revived.map((c) => ({ key: c.key }))];
  const retired = [
    ...d.removed.map((r) => ({ key: r.key })),
    ...retiredNow.map((c) => ({ key: c.key })),
  ];
  const nothing = added.length + changed.length + retired.length === 0;
  const snapshotOf = (key: string) =>
    names.data?.version.snapshot.rules.find((r) => r.key === key) ??
    older.data?.version.snapshot.rules.find((r) => r.key === key);

  return (
    <div className={s.compare}>
      <h3 className={shared.heading}>
        {t("playbook.versions.compareTitle", { from: d.from, to: d.to })}
      </h3>
      {nothing && <p className={shared.muted}>{t("playbook.versions.compareSame")}</p>}

      {added.length > 0 && (
        <section className={s.diffGroup} aria-label={t("playbook.versions.added")}>
          <h4 className={shared.label}>
            <Tag tone="success">{t("playbook.versions.added")}</Tag>
          </h4>
          <ul className={s.diffList}>
            {added.map((a) => {
              const r = "title" in a ? (a as Snapshot) : snapshotOf(a.key);
              return r ? (
                <RuleCard key={a.key} rule={r} />
              ) : (
                <li key={a.key} className={s.diffItem}>
                  <p className={s.diffTitle}>{a.key}</p>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {changed.length > 0 && (
        <section className={s.diffGroup} aria-label={t("playbook.versions.changed")}>
          <h4 className={shared.label}>
            <Tag tone="info">{t("playbook.versions.changed")}</Tag>
          </h4>
          <ul className={s.diffList}>
            {changed.map((c) => (
              <li key={c.key} className={s.diffItem}>
                <p className={s.diffTitle}>
                  {titles.get(c.key) ?? c.key} <span className={shared.mono}>{c.key}</span>
                </p>
                {c.fields.map((f) => (
                  <Field key={f.field} change={f} />
                ))}
              </li>
            ))}
          </ul>
        </section>
      )}

      {retired.length > 0 && (
        <section className={s.diffGroup} aria-label={t("playbook.versions.retired")}>
          <h4 className={shared.label}>
            <Tag tone="danger">{t("playbook.versions.retired")}</Tag>
          </h4>
          <ul className={s.diffList}>
            {retired.map((r) => {
              const rule = older.data?.version.snapshot.rules.find((x) => x.key === r.key);
              return (
                <li key={r.key} className={s.diffItem}>
                  <p className={s.diffTitle}>
                    {rule?.title ?? r.key} <span className={shared.mono}>{r.key}</span>
                  </p>
                  {rule && <p className={s.fieldBody}>{rule.body}</p>}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

export function Versions({ isAdmin }: { isAdmin: boolean }) {
  const versions = useVersions();
  const proposals = useAllProposals();
  const recent = useRecentArticleVersions();
  const { restoreVersion } = usePlaybookMutations();
  const showError = useApiErrorToast();
  const toast = useToast();
  const [selected, setSelected] = useState<number[]>([]);
  const [restoring, setRestoring] = useState<number | null>(null);

  // Articles on the first page of the article list, grouped by the version they were written with.
  const writtenWith = useMemo(() => {
    const map = new Map<number, { id: string; title: string }[]>();
    for (const a of recent.data?.articles ?? []) {
      if (!a.playbook_version) continue;
      const list = map.get(a.playbook_version.number) ?? [];
      list.push({ id: a.id, title: a.title });
      map.set(a.playbook_version.number, list);
    }
    return map;
  }, [recent.data]);

  const byProposal = useMemo(
    () => new Map((proposals.data?.proposals ?? []).map((p) => [p.id, p])),
    [proposals.data],
  );

  if (versions.isPending) {
    return (
      <div className={shared.loading} role="status" aria-label={t("app.loading")}>
        <Skeleton variant="text" lines={5} />
      </div>
    );
  }
  if (versions.isError) {
    return (
      <Banner
        tone="danger"
        action={
          <Button size="sm" onClick={() => void versions.refetch()}>
            {t("playbook.retry")}
          </Button>
        }
      >
        {t("playbook.loadFailed")}
      </Banner>
    );
  }
  const list = versions.data.versions;
  if (list.length === 0) {
    return <EmptyState title={t("playbook.versions.empty")} />;
  }
  const current = list[0]?.number;
  const pair = [...selected].sort((a, b) => a - b);

  function toggle(n: number, on: boolean) {
    setSelected((prev) => {
      if (!on) return prev.filter((x) => x !== n);
      // A third pick replaces the earliest pick.
      return [...prev, n].slice(-2);
    });
  }

  return (
    <div className={s.layout}>
      <div className={shared.stack}>
        <h2 className={shared.heading}>{t("playbook.versions.heading")}</h2>
        <p className={shared.muted}>{t("playbook.versions.compareHelp")}</p>
        <ul className={s.list} aria-label={t("playbook.versions.heading")}>
          {list.map((v) => {
            const p = v.proposal_id ? byProposal.get(v.proposal_id) : undefined;
            const picked = selected.includes(v.number);
            return (
              <li key={v.id} className={s.version} data-selected={picked || undefined}>
                <Checkbox
                  checked={picked}
                  onChange={(e) => toggle(v.number, e.target.checked)}
                  aria-label={t("playbook.versions.selectLabel", { number: v.number })}
                >
                  <span className="visually-hidden">{t("playbook.versions.select")}</span>
                </Checkbox>
                <div className={s.vBody}>
                  <div className={s.vTitle}>
                    <span className={s.vNumber}>{t("playbook.version", { number: v.number })}</span>
                    {v.number === current && (
                      <Tag tone="success">{t("playbook.versions.current")}</Tag>
                    )}
                    <span className={shared.muted}>{formatDate(v.created_at)}</span>
                  </div>
                  <p className={s.vNote}>{v.note}</p>
                  <div className={shared.row}>
                    {p && <Tag>{t(SOURCE_KEY[p.source])}</Tag>}
                    <span className={shared.muted}>
                      {v.created_by
                        ? t("playbook.versions.by.person")
                        : t("playbook.versions.by.system")}
                    </span>
                    <span className={shared.muted}>
                      {t("playbook.versions.rules", { count: v.rule_count })}
                    </span>
                    {p && (
                      <span className={shared.muted}>
                        {p.change_count === 1
                          ? t("playbook.versions.changeCount.one")
                          : t("playbook.versions.changeCount", { count: p.change_count })}
                      </span>
                    )}
                  </div>
                  {v.change_summary && <ChangeSummaryView summary={v.change_summary} />}
                  {recent.isSuccess && <WrittenWith articles={writtenWith.get(v.number) ?? []} />}
                  {isAdmin && v.number !== current && (
                    <div>
                      <Button size="sm" onClick={() => setRestoring(v.number)}>
                        {t("playbook.versions.restore")}
                      </Button>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        {recent.isError ? (
          <p className={shared.muted}>{t("playbook.versions.articlesFailed")}</p>
        ) : (
          <p className={shared.muted}>
            {t("playbook.versions.articlesNote", { count: recent.data?.articles.length ?? 0 })}
          </p>
        )}
      </div>

      <div>
        {pair.length === 2 ? (
          <Compare from={pair[0] as number} to={pair[1] as number} />
        ) : (
          <div className={s.compare}>
            <h3 className={shared.heading}>{t("playbook.versions.compareHeading")}</h3>
            <p className={shared.muted}>
              {pair.length === 1
                ? t("playbook.versions.compareOne")
                : t("playbook.versions.compareNeed")}
            </p>
          </div>
        )}
        {pair.length > 0 && (
          <Button variant="quiet" onClick={() => setSelected([])}>
            {t("playbook.versions.clear")}
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={restoring !== null}
        onOpenChange={(open) => {
          if (!open) setRestoring(null);
        }}
        title={t("playbook.versions.restoreTitle", { number: restoring ?? 0 })}
        description={t("playbook.versions.restoreBody", {
          number: restoring ?? 0,
          next: (current ?? 0) + 1,
        })}
        confirmLabel={t("playbook.versions.restoreConfirm")}
        onConfirm={async () => {
          if (restoring === null) return;
          try {
            const res = await restoreVersion.mutateAsync(restoring);
            toast.show({
              tone: "success",
              title: t("playbook.versions.restored", {
                number: res.restored_from,
                next: res.version.number,
              }),
            });
          } catch (err) {
            showError(err, { title: t("playbook.versions.restoreFailed") });
            throw err;
          }
        }}
      />
    </div>
  );
}
