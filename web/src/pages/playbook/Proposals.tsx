import { useMemo, useState } from "react";
import { useSiteLanguage } from "../../hooks/useSiteLanguage.js";
import { formatDate, t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { StatusDot } from "../../ui/StatusDot.js";
import { Tag } from "../../ui/Tag.js";
import {
  type ProposalListItem,
  type Snapshot,
  usePlaybook,
  useProposal,
  useProposalList,
} from "./api.js";
import { ChangeView } from "./ChangeView.js";
import { SOURCE_KEY } from "./lib.js";
import { type AppliedOutcome, ProposalDoc } from "./ProposalDoc.js";
import s from "./ProposalDoc.module.css";
import shared from "./shared.module.css";

function Loading() {
  return (
    <div className={shared.loading} role="status" aria-label={t("app.loading")}>
      <Skeleton variant="text" lines={3} />
      <Skeleton variant="block" />
    </div>
  );
}

function PendingDoc({
  id,
  active,
  lang,
  isAdmin,
  onApplied,
}: {
  id: string;
  active: ReadonlyMap<string, Snapshot>;
  lang: string;
  isAdmin: boolean;
  onApplied: (o: AppliedOutcome) => void;
}) {
  const q = useProposal(id);
  if (q.isPending) return <Loading />;
  if (q.isError && !q.data) {
    return (
      <Banner
        tone="danger"
        action={
          <Button size="sm" onClick={() => void q.refetch()}>
            {t("playbook.retry")}
          </Button>
        }
      >
        {t("playbook.proposals.detailFailed")}
      </Banner>
    );
  }
  return (
    <ProposalDoc
      proposal={q.data.proposal}
      active={active}
      lang={lang}
      isAdmin={isAdmin}
      onApplied={onApplied}
    />
  );
}

function PastRow({ item, lang }: { item: ProposalListItem; lang: string }) {
  const [open, setOpen] = useState(false);
  const detail = useProposal(item.id, open);
  return (
    <li className={s.past}>
      <div className={s.pastHead}>
        <Tag>{t(SOURCE_KEY[item.source])}</Tag>
        <p className={s.pastSummary}>{item.summary}</p>
        <StatusDot tone={item.status === "applied" ? "success" : "neutral"}>
          {item.status === "applied"
            ? t("playbook.proposals.outcome.applied")
            : t("playbook.proposals.outcome.declined")}
        </StatusDot>
        <span className={shared.muted}>
          {item.decided_at
            ? t("playbook.proposals.decidedOn", { date: formatDate(item.decided_at) })
            : t("playbook.proposals.proposedOn", { date: formatDate(item.created_at) })}
        </span>
        <span className={shared.muted}>
          {item.change_count === 1
            ? t("playbook.proposals.changeCount.one")
            : t("playbook.proposals.changeCount", { count: item.change_count })}
        </span>
        <Button size="sm" variant="quiet" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? t("playbook.proposals.hide") : t("playbook.proposals.show")}
        </Button>
      </div>
      {open &&
        (detail.isPending ? (
          <Loading />
        ) : detail.isError ? (
          <Banner tone="danger">{t("playbook.proposals.detailFailed")}</Banner>
        ) : (
          <div className={s.pastChanges}>
            {detail.data.proposal.changes.map((c, i) => (
              <ChangeView
                key={c.id}
                change={c}
                index={i}
                total={detail.data.proposal.changes.length}
                lang={lang}
                stale={null}
                controls={undefined}
              />
            ))}
          </div>
        ))}
    </li>
  );
}

export function Proposals({
  isAdmin,
  onOpenLearning,
}: {
  isAdmin: boolean;
  onOpenLearning: () => void;
}) {
  const pending = useProposalList("pending");
  const applied = useProposalList("applied");
  const declined = useProposalList("declined");
  const playbook = usePlaybook();
  const lang = useSiteLanguage();
  const [outcome, setOutcome] = useState<AppliedOutcome | null>(null);

  const active = useMemo(() => {
    const map = new Map<string, Snapshot>();
    for (const c of playbook.data?.categories ?? []) {
      for (const r of c.rules) map.set(r.key, r);
    }
    return map;
  }, [playbook.data]);

  const past = useMemo(
    () =>
      [...(applied.data?.proposals ?? []), ...(declined.data?.proposals ?? [])].sort((a, b) =>
        (b.decided_at ?? b.created_at).localeCompare(a.decided_at ?? a.created_at),
      ),
    [applied.data, declined.data],
  );

  const conflicts = outcome?.lines.filter((l) => l.tone === "conflict") ?? [];

  return (
    <div className={shared.stack}>
      {outcome && (
        <Banner
          tone={conflicts.length > 0 ? "warning" : "success"}
          title={t("playbook.result.title")}
          onDismiss={() => setOutcome(null)}
        >
          <ul className={s.result}>
            <li>
              {outcome.versionNumber !== null
                ? t("playbook.result.version", { number: outcome.versionNumber })
                : t("playbook.result.noVersion")}
            </li>
            {outcome.lines.map((l) => (
              <li key={`${l.tone}-${l.rule}`}>
                {l.tone === "applied" && t("playbook.result.applied", { rule: l.rule })}
                {l.tone === "declined" && t("playbook.result.declined", { rule: l.rule })}
                {l.tone === "conflict" &&
                  t("playbook.result.conflict", { rule: l.rule, message: l.message ?? "" })}
              </li>
            ))}
            {conflicts.length > 0 && (
              <li>{t("playbook.result.conflictLead", { count: conflicts.length })}</li>
            )}
            {outcome.stillPending > 0 && (
              <li>{t("playbook.result.stillPending", { count: outcome.stillPending })}</li>
            )}
          </ul>
        </Banner>
      )}

      <div className={shared.stack}>
        <h2 className={shared.heading}>{t("playbook.proposals.heading")}</h2>
        {pending.isPending ? (
          <Loading />
        ) : pending.isError && !pending.data ? (
          <Banner
            tone="danger"
            action={
              <Button size="sm" onClick={() => void pending.refetch()}>
                {t("playbook.retry")}
              </Button>
            }
          >
            {t("playbook.loadFailed")}
          </Banner>
        ) : pending.data.proposals.length === 0 ? (
          <EmptyState
            title={t("playbook.proposals.empty.title")}
            action={<Button onClick={onOpenLearning}>{t("playbook.proposals.emptyAction")}</Button>}
          >
            {t("playbook.proposals.empty.body")}
          </EmptyState>
        ) : (
          pending.data.proposals.map((p) => (
            <PendingDoc
              key={p.id}
              id={p.id}
              active={active}
              lang={lang}
              isAdmin={isAdmin}
              onApplied={setOutcome}
            />
          ))
        )}
      </div>

      <div className={shared.stack}>
        <h2 className={shared.heading}>{t("playbook.proposals.past")}</h2>
        {applied.isPending || declined.isPending ? (
          <Loading />
        ) : applied.isError || declined.isError ? (
          <Banner tone="danger">{t("playbook.loadFailed")}</Banner>
        ) : past.length === 0 ? (
          <p className={shared.muted}>{t("playbook.proposals.pastEmpty")}</p>
        ) : (
          <ul aria-label={t("playbook.proposals.past")} className={s.pastList}>
            {past.map((p) => (
              <PastRow key={p.id} item={p} lang={lang} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
