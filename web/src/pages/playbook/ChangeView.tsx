import type { EvidenceLevel, RuleTier } from "@scp/shared";
import type { ReactNode } from "react";
import { type MessageKey, t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { DiffText } from "../../ui/DiffText.js";
import { StatusDot } from "../../ui/StatusDot.js";
import { Tag } from "../../ui/Tag.js";
import type { ProposalChange } from "./api.js";
import s from "./ChangeView.module.css";
import { Evidence } from "./Evidence.js";
import { categoryLabel, readEvidence } from "./lib.js";
import shared from "./shared.module.css";

export type EditedRule = {
  title: string;
  body: string;
  why: string;
  applies_to: string;
  set_aside_when: string;
  tier: RuleTier;
};

/** The advice fields shown on a rule, with a label message each. */
export const ADVICE_FIELDS = [
  { field: "why", label: "playbook.rule.why" },
  { field: "applies_to", label: "playbook.rule.appliesTo" },
  { field: "set_aside_when", label: "playbook.rule.setAsideWhen" },
] as const satisfies ReadonlyArray<{ field: keyof EditedRule; label: MessageKey }>;

const ACTION_KEY: Record<ProposalChange["action"], MessageKey> = {
  add: "playbook.change.add",
  modify: "playbook.change.modify",
  retire: "playbook.change.retire",
};

function EvidenceLevelTag({ value }: { value: EvidenceLevel }) {
  return (
    <Tag tone={value === "contested" ? "warning" : "neutral"}>
      {t(`playbook.evidenceLevel.${value}` as MessageKey)}
    </Tag>
  );
}

/**
 * One proposed change, set as a short document: what changes (a word-level diff for edited
 * rules), why, and the evidence. Decision controls are passed in, so the same view serves
 * pending proposals and the read-only history.
 */
export function ChangeView({
  change,
  index,
  total,
  lang,
  stale,
  edited,
  controls,
}: {
  change: ProposalChange;
  index: number;
  total: number;
  lang: string;
  stale: string | null;
  edited?: EditedRule | undefined;
  controls?: ReactNode;
}) {
  const before = change.before;
  const proposed = change.after;
  // What would be in the playbook if this change is accepted (with the admin's own edit, if any).
  const after = proposed && edited ? { ...proposed, ...edited } : proposed;
  const view = readEvidence(change.evidence);
  const title = (after ?? before)?.title ?? change.rule_key;

  const levelChanged = Boolean(before && after && before.evidence_level !== after.evidence_level);
  const categoryChanged = Boolean(before && after && before.category !== after.category);
  const tierChanged = Boolean(before && after && before.tier !== after.tier);
  const titleChanged = Boolean(before && after && before.title !== after.title);

  return (
    <article className={s.change} aria-label={`${t(ACTION_KEY[change.action])}: ${title}`}>
      <div className={s.head}>
        <Tag
          tone={
            change.action === "retire" ? "danger" : change.action === "add" ? "success" : "info"
          }
        >
          {t(ACTION_KEY[change.action])}
        </Tag>
        <h4 className={s.ruleTitle}>{title}</h4>
        <span className={shared.mono}>{change.rule_key}</span>
        <span className={s.ordinal}>{t("playbook.change.number", { n: index + 1, total })}</span>
        {edited && <Tag tone="accent">{t("playbook.change.editedBadge")}</Tag>}
      </div>

      {stale && (
        <Banner tone="warning" title={t("playbook.change.stale")}>
          {t("playbook.change.staleHelp", { reason: stale })}
        </Banner>
      )}

      {change.action === "add" && after && (
        <>
          <div className={s.block}>
            <h5 className={shared.label}>{t("playbook.change.textHeading")}</h5>
            {edited && proposed ? (
              <DiffText before={proposed.body} after={after.body} className={s.diff} />
            ) : (
              <p className={s.ruleText}>{after.body}</p>
            )}
          </div>
          {ADVICE_FIELDS.map(({ field, label }) =>
            after[field] ? (
              <div className={s.block} key={field}>
                <h5 className={shared.label}>{t(label)}</h5>
                <p className={s.ruleText}>{after[field]}</p>
              </div>
            ) : null,
          )}
          <div className={s.facts}>
            <div className={s.fact}>
              <h5 className={shared.label}>{t("playbook.rule.evidenceLevel")}</h5>
              <span>
                <EvidenceLevelTag value={after.evidence_level} />
              </span>
            </div>
            <div className={s.fact}>
              <h5 className={shared.label}>{t("playbook.rule.category")}</h5>
              <p className={s.factText}>{categoryLabel(after.category)}</p>
            </div>
            <div className={s.fact}>
              <h5 className={shared.label}>{t("playbook.rule.tier")}</h5>
              <p className={s.factText}>{t(`playbook.tier.${after.tier}` as MessageKey)}</p>
            </div>
          </div>
        </>
      )}

      {change.action === "modify" && before && after && (
        <>
          {titleChanged && (
            <div className={s.block}>
              <h5 className={shared.label}>{t("playbook.change.titleHeading")}</h5>
              <DiffText before={before.title} after={after.title} />
            </div>
          )}
          {before.body !== after.body ? (
            <div className={s.block}>
              <h5 className={shared.label}>{t("playbook.change.textHeading")}</h5>
              <DiffText before={before.body} after={after.body} className={s.diff} />
            </div>
          ) : (
            <div className={s.block}>
              <h5 className={shared.label}>{t("playbook.change.textHeading")}</h5>
              <p className={s.ruleText}>{after.body}</p>
              <p className={shared.muted}>{t("playbook.change.textUnchanged")}</p>
            </div>
          )}
          {ADVICE_FIELDS.map(({ field, label }) =>
            before[field] !== after[field] ? (
              <div className={s.block} key={field}>
                <h5 className={shared.label}>{t(label)}</h5>
                <DiffText before={before[field]} after={after[field]} className={s.diff} />
              </div>
            ) : null,
          )}
          <div className={s.facts}>
            {levelChanged && (
              <div className={s.fact}>
                <h5 className={shared.label}>{t("playbook.rule.evidenceLevel")}</h5>
                <p className={s.factText}>
                  {t("playbook.change.levelChange", {
                    from: t(`playbook.evidenceLevel.${before.evidence_level}` as MessageKey),
                    to: t(`playbook.evidenceLevel.${after.evidence_level}` as MessageKey),
                  })}
                </p>
              </div>
            )}
            {tierChanged && (
              <div className={s.fact}>
                <h5 className={shared.label}>{t("playbook.rule.tier")}</h5>
                <p className={s.factText}>
                  {t("playbook.change.tierChange", {
                    from: t(`playbook.tier.${before.tier}` as MessageKey),
                    to: t(`playbook.tier.${after.tier}` as MessageKey),
                  })}
                </p>
              </div>
            )}
            {categoryChanged && (
              <div className={s.fact}>
                <h5 className={shared.label}>{t("playbook.rule.category")}</h5>
                <p className={s.factText}>
                  {t("playbook.change.categoryChange", {
                    from: categoryLabel(before.category),
                    to: categoryLabel(after.category),
                  })}
                </p>
              </div>
            )}
          </div>
        </>
      )}

      {change.action === "retire" && before && (
        <>
          <div className={s.block}>
            <h5 className={shared.label}>{t("playbook.change.retireHeading")}</h5>
            <p className={`${s.ruleText} ${s.retiring}`}>{before.body}</p>
          </div>
          <div className={s.facts}>
            <div className={s.fact}>
              <h5 className={shared.label}>{t("playbook.rule.evidenceLevel")}</h5>
              <span>
                <EvidenceLevelTag value={before.evidence_level} />
              </span>
            </div>
          </div>
        </>
      )}

      <div className={s.block}>
        <h5 className={shared.label}>{t("playbook.change.rationale")}</h5>
        <p className={s.rationale}>{change.rationale || t("playbook.change.noRationale")}</p>
      </div>

      <div className={s.block}>
        <h5 className={shared.label}>{t("playbook.evidence.heading")}</h5>
        <Evidence change={change} view={view} lang={lang} />
      </div>

      {edited && <p className={shared.muted}>{t("playbook.change.editedNote")}</p>}

      {change.status !== "pending" && (
        <div className={s.outcome}>
          <StatusDot tone={change.status === "approved" ? "success" : "neutral"}>
            {change.status === "approved"
              ? t("playbook.proposals.changeOutcome.approved")
              : t("playbook.proposals.changeOutcome.declined")}
          </StatusDot>
          {change.edited && <Tag tone="accent">{t("playbook.change.editedWhenAccepted")}</Tag>}
          {change.decision_reason && (
            <p className={shared.muted}>
              {t("playbook.change.reason", { reason: change.decision_reason })}
            </p>
          )}
        </div>
      )}
      {controls && <div className={s.decision}>{controls}</div>}
    </article>
  );
}
