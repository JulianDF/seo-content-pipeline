import { Check, Pencil, X } from "lucide-react";
import { useState } from "react";
import { useApiErrorToast } from "../../api/errors.js";
import { useUnsaved } from "../../hooks/useUnsaved.js";
import { formatDate, t } from "../../i18n/t.js";
import { Button } from "../../ui/Button.js";
import { ChipGroup } from "../../ui/ChipGroup.js";
import { ConfirmDialog } from "../../ui/ConfirmDialog.js";
import { Field } from "../../ui/Field.js";
import { Tag } from "../../ui/Tag.js";
import { TextInput } from "../../ui/TextInput.js";
import { ToggleButton } from "../../ui/ToggleGroup.js";
import { Tooltip } from "../../ui/Tooltip.js";
import {
  type Decision as DecisionBody,
  type Proposal,
  type ProposalChange,
  type RuleEdit,
  type Snapshot,
  usePlaybookMutations,
} from "./api.js";
import { ChangeView, type EditedRule } from "./ChangeView.js";
import cv from "./ChangeView.module.css";
import { EditChangeDialog } from "./EditChangeDialog.js";
import { SOURCE_KEY, staleReason } from "./lib.js";
import s from "./ProposalDoc.module.css";
import { RunReportDetails } from "./RunReport.js";
import shared from "./shared.module.css";

type Decision = "accept" | "reject";

export type AppliedOutcome = {
  proposalId: string;
  versionNumber: number | null;
  lines: { tone: "applied" | "declined" | "conflict"; rule: string; message?: string }[];
  /** Changes of the proposal that nobody has decided yet (they stay pending). */
  stillPending: number;
};

const REASONS = [
  "playbook.reason.notRelevant",
  "playbook.reason.covered",
  "playbook.reason.tooStrict",
  "playbook.reason.thinEvidence",
] as const;

/**
 * A pending proposal as one document. The admin decides changes (accept, reject with a reason,
 * or edit and accept) and applies the decided ones in one step. Changes left undecided stay
 * pending for later. Editors read the same evidence but get no decision controls.
 */
export function ProposalDoc({
  proposal,
  active,
  lang,
  isAdmin,
  onApplied,
}: {
  proposal: Proposal;
  active: ReadonlyMap<string, Snapshot>;
  lang: string;
  isAdmin: boolean;
  onApplied: (outcome: AppliedOutcome) => void;
}) {
  const showError = useApiErrorToast();
  const { decide } = usePlaybookMutations();
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [edits, setEdits] = useState<Record<string, EditedRule>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);

  const pending = proposal.changes.filter((c) => c.status === "pending");
  const accepted = pending.filter((c) => decisions[c.id] === "accept");
  const rejected = pending.filter((c) => decisions[c.id] === "reject");
  const open = pending.length - accepted.length - rejected.length;
  const anyDecided = accepted.length + rejected.length > 0;
  useUnsaved(isAdmin && anyDecided);

  function setDecision(id: string, d: Decision | null) {
    setDecisions((prev) => {
      const next = { ...prev };
      if (d === null) delete next[id];
      else next[id] = d;
      return next;
    });
    // A rejected change keeps no edit, an accepted one keeps no reason.
    if (d !== "accept") {
      setEdits((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
    if (d !== "reject") {
      setReasons((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  }

  function rejectRest() {
    setDecisions((prev) => {
      const next = { ...prev };
      for (const c of pending) if (!next[c.id]) next[c.id] = "reject";
      return next;
    });
  }

  const editingChange = editing ? proposal.changes.find((c) => c.id === editing) : undefined;

  function submit(): Promise<void> {
    const body: DecisionBody[] = [];
    for (const c of pending) {
      const d = decisions[c.id];
      if (d === "reject") {
        const reason = reasons[c.id]?.trim();
        body.push({ change_id: c.id, approve: false, ...(reason ? { reason } : {}) });
      } else if (d === "accept") {
        const e = edits[c.id];
        const edited: RuleEdit = {};
        if (e && c.after) {
          if (e.title !== c.after.title) edited.title = e.title;
          if (e.body !== c.after.body) edited.body = e.body;
          if (e.why !== c.after.why) edited.why = e.why;
          if (e.applies_to !== c.after.applies_to) edited.applies_to = e.applies_to;
          if (e.set_aside_when !== c.after.set_aside_when) edited.set_aside_when = e.set_aside_when;
          if (e.tier !== c.after.tier) edited.tier = e.tier;
        }
        body.push({
          change_id: c.id,
          approve: true,
          ...(Object.keys(edited).length > 0 ? { edited } : {}),
        });
      }
    }
    return decide
      .mutateAsync({ proposalId: proposal.id, decisions: body })
      .then((result) => {
        const byId = new Map(proposal.changes.map((c) => [c.id, c]));
        // Decided changes leave the local state; undecided ones keep theirs.
        const decidedIds = new Set(body.map((b) => b.change_id));
        const drop = <T,>(rec: Record<string, T>) =>
          Object.fromEntries(Object.entries(rec).filter(([id]) => !decidedIds.has(id)));
        setDecisions(drop);
        setEdits(drop);
        setReasons(drop);
        onApplied({
          proposalId: proposal.id,
          versionNumber: result.version?.number ?? null,
          stillPending: pending.length - body.length,
          lines: result.results.map((r) => ({
            tone: r.status,
            rule: byId.get(r.change_id)?.after?.title ?? byId.get(r.change_id)?.before?.title ?? "",
            ...(r.message ? { message: r.message } : {}),
          })),
        });
      })
      .catch((err: unknown) => {
        showError(err, { title: t("playbook.apply.failed") });
        throw err;
      });
  }

  function controls(c: ProposalChange, n: number) {
    if (!isAdmin) {
      return <p className={shared.muted}>{t("playbook.decision.adminOnly")}</p>;
    }
    const d = decisions[c.id];
    const isEdited = Boolean(edits[c.id]);
    const stale = staleReason(c, active) !== null;
    const retire = c.action === "retire";
    return (
      <>
        <fieldset className={cv.toggles}>
          <legend className="visually-hidden">{t("playbook.decision.group", { n: n + 1 })}</legend>
          <ToggleButton
            size="sm"
            className={cv.toggle}
            pressed={d === "accept" && !isEdited}
            icon={<Check aria-hidden="true" />}
            onClick={() => setDecision(c.id, "accept")}
          >
            {t("playbook.decision.accept")}
          </ToggleButton>
          <ToggleButton
            size="sm"
            className={`${cv.toggle} ${cv.reject}`}
            pressed={d === "reject"}
            icon={<X aria-hidden="true" />}
            onClick={() => setDecision(c.id, "reject")}
          >
            {t("playbook.decision.reject")}
          </ToggleButton>
          {retire ? (
            <Tooltip content={t("playbook.decision.editRetire")}>
              <span>
                <Button size="sm" icon={<Pencil aria-hidden="true" />} disabled>
                  {t("playbook.decision.edit")}
                </Button>
              </span>
            </Tooltip>
          ) : (
            <ToggleButton
              size="sm"
              className={cv.toggle}
              pressed={d === "accept" && isEdited}
              icon={<Pencil aria-hidden="true" />}
              onClick={() => setEditing(c.id)}
            >
              {t("playbook.decision.edit")}
            </ToggleButton>
          )}
        </fieldset>
        {d && (
          <Button size="sm" variant="quiet" onClick={() => setDecision(c.id, null)}>
            {t("playbook.decision.undo")}
          </Button>
        )}
        <span className={cv.decided} aria-live="polite">
          {d === "accept" && <Tag tone="success">{t("playbook.decision.accepted")}</Tag>}
          {d === "reject" && <Tag>{t("playbook.decision.rejected")}</Tag>}
          {!d && <Tag tone="warning">{t("playbook.decision.undecided")}</Tag>}
          {d === "accept" && stale && <Tag tone="warning">{t("playbook.change.stale")}</Tag>}
        </span>
        {d === "reject" && (
          <RejectionReason
            n={n + 1}
            value={reasons[c.id] ?? ""}
            onChange={(v) => setReasons((prev) => ({ ...prev, [c.id]: v }))}
          />
        )}
      </>
    );
  }

  const noneAccepted = accepted.length === 0;

  return (
    <section className={s.doc} aria-label={proposal.summary || t(SOURCE_KEY[proposal.source])}>
      <header className={s.header}>
        <div className={s.meta}>
          <Tag tone="accent">
            {t("playbook.proposals.from", { source: t(SOURCE_KEY[proposal.source]) })}
          </Tag>
          <span>
            {t("playbook.proposals.proposedOn", { date: formatDate(proposal.created_at) })}
          </span>
          <span>
            {proposal.changes.length === 1
              ? t("playbook.proposals.changeCount.one")
              : t("playbook.proposals.changeCount", { count: proposal.changes.length })}
          </span>
        </div>
        <h3 className={s.summary}>{proposal.summary}</h3>
        {proposal.run_report && <RunReportDetails report={proposal.run_report} />}
      </header>

      <div className={s.changes}>
        {proposal.changes.map((c, i) => (
          <ChangeView
            key={c.id}
            change={c}
            index={i}
            total={proposal.changes.length}
            lang={lang}
            stale={c.status === "pending" ? staleReason(c, active) : null}
            edited={edits[c.id]}
            controls={c.status === "pending" ? controls(c, i) : undefined}
          />
        ))}
      </div>

      {isAdmin && (
        <div className={s.applyBar}>
          <div className={s.applyText}>
            <span aria-live="polite">
              {t("playbook.apply.summary", {
                accepted: accepted.length,
                rejected: rejected.length,
                open,
              })}
            </span>
            {open > 0 && anyDecided && (
              <span className={shared.muted}>{t("playbook.apply.partial", { count: open })}</span>
            )}
            {!anyDecided && <span className={shared.muted}>{t("playbook.apply.needOne")}</span>}
            {anyDecided && noneAccepted && (
              <span className={shared.muted}>{t("playbook.apply.nothing")}</span>
            )}
          </div>
          <div className={s.applyActions}>
            {open > 0 && (
              <Button variant="quiet" onClick={rejectRest}>
                {t("playbook.apply.rejectRest", { count: open })}
              </Button>
            )}
            <Button variant="primary" disabled={!anyDecided} onClick={() => setConfirm(true)}>
              {t("playbook.apply.button")}
            </Button>
          </div>
        </div>
      )}

      {editingChange?.after && (
        <EditChangeDialog
          key={editingChange.id}
          open
          onOpenChange={(o) => {
            if (!o) setEditing(null);
          }}
          initial={
            edits[editingChange.id] ?? {
              title: editingChange.after.title,
              body: editingChange.after.body,
              why: editingChange.after.why,
              applies_to: editingChange.after.applies_to,
              set_aside_when: editingChange.after.set_aside_when,
              tier: editingChange.after.tier,
            }
          }
          hasEdit={Boolean(edits[editingChange.id])}
          onSave={(rule) => {
            const id = editingChange.id;
            setEdits((prev) => ({ ...prev, [id]: rule }));
            setDecisions((prev) => ({ ...prev, [id]: "accept" }));
          }}
          onRevert={() => {
            const id = editingChange.id;
            setEdits((prev) => {
              const next = { ...prev };
              delete next[id];
              return next;
            });
          }}
        />
      )}

      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t("playbook.apply.confirmTitle")}
        description={
          (noneAccepted ? t("playbook.apply.confirmBodyNone") : t("playbook.apply.confirmBody")) +
          (open > 0 ? ` ${t("playbook.apply.confirmOpen", { count: open })}` : "")
        }
        confirmLabel={noneAccepted ? t("playbook.apply.confirmNone") : t("playbook.apply.confirm")}
        onConfirm={submit}
      >
        <p className={shared.muted}>
          {t("playbook.apply.summary", {
            accepted: accepted.length,
            rejected: rejected.length,
            open,
          })}
        </p>
      </ConfirmDialog>
    </section>
  );
}

/** A short reason for a rejection, picked from common ones or typed. Optional; kept in the history. */
function RejectionReason({
  n,
  value,
  onChange,
}: {
  n: number;
  value: string;
  onChange: (value: string) => void;
}) {
  const chips = REASONS.map((key) => ({ value: key, label: t(key) }));
  const chosen = chips.find((c) => c.label === value)?.value ?? null;
  return (
    <div className={cv.reason}>
      <ChipGroup
        label={t("playbook.reason.quick", { n })}
        chips={chips}
        value={chosen}
        onValueChange={(v) => onChange(v ? t(v) : "")}
      />
      <Field label={t("playbook.reason.label", { n })} optional className={cv.reasonField}>
        <TextInput
          size="sm"
          value={value}
          maxLength={2000}
          placeholder={t("playbook.reason.placeholder")}
          onChange={(e) => onChange(e.target.value)}
        />
      </Field>
    </div>
  );
}
