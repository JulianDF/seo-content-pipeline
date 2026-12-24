import {
  EVIDENCE_LEVELS,
  type EvidenceLevel,
  RULE_ACTORS,
  RULE_CATEGORIES,
  RULE_TIERS,
} from "@scp/shared";
import { CATEGORY_ORDER } from "@scp/shared/playbook";
import { Pencil, Plus, Search, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useApiErrorToast } from "../../api/errors.js";
import {
  formatDate,
  formatDateTime,
  formatNumber,
  formatRelative,
  type MessageKey,
  t,
} from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { ConfirmDialog } from "../../ui/ConfirmDialog.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { Field } from "../../ui/Field.js";
import { Link } from "../../ui/Link.js";
import { Select } from "../../ui/Select.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { Tag } from "../../ui/Tag.js";
import { TextInput } from "../../ui/TextInput.js";
import { useToast } from "../../ui/Toast.js";
import {
  type PlaybookRule,
  type RuleHealth,
  useLearningSummary,
  usePlaybook,
  usePlaybookMutations,
} from "./api.js";
import { actorLabel, categoryLabel, ORIGIN_KEY } from "./lib.js";
import { RuleDialog } from "./RuleDialog.js";
import s from "./Rules.module.css";
import shared from "./shared.module.css";

const TIER_TONE = { must: "danger", should: "info", nice: "neutral" } as const;

function Health({ row, windowDays }: { row: RuleHealth; windowDays: number }) {
  return (
    <div className={s.health}>
      <div className={s.healthHead}>
        <span className={shared.label}>{t("playbook.rules.health")}</span>
        {row.status === "often_missed" && (
          <Tag tone="warning">{t("playbook.rules.healthStatus.often_missed")}</Tag>
        )}
        <span className={shared.muted}>
          {t("playbook.rules.healthWindow", { days: windowDays })}
        </span>
      </div>
      <span>
        {t("playbook.rules.healthCounts", {
          assessed: row.assessed,
          met: row.met,
          missed: row.missed,
        })}
      </span>
    </div>
  );
}

function RuleItem({
  rule,
  health,
  windowDays,
  isAdmin,
  onEdit,
  onRetire,
}: {
  rule: PlaybookRule;
  health: RuleHealth | undefined;
  windowDays: number;
  isAdmin: boolean;
  onEdit: () => void;
  onRetire: () => void;
}) {
  const updated = rule.updated_at !== rule.created_at;
  return (
    <li className={s.rule}>
      <div className={s.main}>
        <div className={s.titleRow}>
          <h4 className={s.title}>{rule.title}</h4>
          <Tag tone={TIER_TONE[rule.tier]}>{t(`playbook.tier.${rule.tier}` as MessageKey)}</Tag>
          <Tag tone={rule.evidence_level === "contested" ? "warning" : "neutral"}>
            {t(`playbook.evidenceLevel.${rule.evidence_level}` as MessageKey)}
          </Tag>
          <Tag tone={rule.acted_by === "writer" ? "neutral" : "info"}>
            {t("playbook.rules.actedBy", { who: actorLabel(rule.acted_by) })}
          </Tag>
          <span className={shared.mono}>{rule.key}</span>
        </div>
        <p className={s.body}>{rule.body}</p>
        <div className={s.facts}>
          {rule.why && (
            <p className={s.fact}>
              <span className={s.factLabel}>{t("playbook.rule.why")}</span>
              <span>{rule.why}</span>
            </p>
          )}
          {rule.person_input && (
            <p className={s.fact}>
              <span className={s.factLabel}>{t("playbook.rule.personInput")}</span>
              <span>{rule.person_input}</span>
            </p>
          )}
          {rule.applies_to && (
            <p className={s.fact}>
              <span className={s.factLabel}>{t("playbook.rule.appliesTo")}</span>
              <span>{rule.applies_to}</span>
            </p>
          )}
          {rule.set_aside_when && (
            <p className={s.fact}>
              <span className={s.factLabel}>{t("playbook.rule.setAsideWhen")}</span>
              <span>{rule.set_aside_when}</span>
            </p>
          )}
          <p className={s.fact}>
            <Tag>{t(ORIGIN_KEY[rule.origin])}</Tag>
            <span>
              {formatDate(rule.created_at)}
              {updated && `, ${t("playbook.rules.updated", { date: formatDate(rule.updated_at) })}`}
            </span>
          </p>
          {rule.sources.length > 0 && (
            <div className={s.fact}>
              <span className={s.factLabel}>{t("playbook.rules.sources")}</span>
              <ul className={s.srcList}>
                {rule.sources.map((src) => (
                  <li key={src.url}>
                    <Link to={src.url} external>
                      {src.title || src.url}
                    </Link>
                    {src.accessed && (
                      <span className={shared.muted}>
                        {" "}
                        {t("playbook.rules.accessed", { date: formatDate(src.accessed) })}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        {health && health.assessed > 0 && <Health row={health} windowDays={windowDays} />}
      </div>
      {isAdmin && (
        <div className={s.actions}>
          <Button
            size="sm"
            variant="quiet"
            icon={<Pencil aria-hidden="true" />}
            aria-label={`${t("playbook.rules.edit")}: ${rule.title}`}
            onClick={onEdit}
          >
            {t("playbook.rules.edit")}
          </Button>
          <Button
            size="sm"
            variant="quiet"
            icon={<Trash2 aria-hidden="true" />}
            aria-label={`${t("playbook.rules.retire")}: ${rule.title}`}
            onClick={onRetire}
          >
            {t("playbook.rules.retire")}
          </Button>
        </div>
      )}
    </li>
  );
}

export function Rules({ isAdmin }: { isAdmin: boolean }) {
  const playbook = usePlaybook();
  const learning = useLearningSummary();
  const toast = useToast();
  const showError = useApiErrorToast();
  const { retireRule } = usePlaybookMutations();

  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [level, setLevel] = useState("");
  // Site health links here with ?acted_by=publisher.
  const [params] = useSearchParams();
  const [actor, setActor] = useState<string>(
    () => RULE_ACTORS.find((a) => a === params.get("acted_by")) ?? "",
  );
  const [tier, setTier] = useState("");
  const [dialog, setDialog] = useState<{ rule?: PlaybookRule } | null>(null);
  const [retiring, setRetiring] = useState<PlaybookRule | null>(null);
  const [retireNote, setRetireNote] = useState("");

  const all = useMemo(
    () => (playbook.data?.categories ?? []).flatMap((c) => c.rules),
    [playbook.data],
  );
  const health = useMemo(
    () => new Map((learning.data?.summary.rule_health ?? []).map((h) => [h.key, h])),
    [learning.data],
  );
  const windowDays = learning.data?.summary.window_days ?? 90;
  const healthAt = learning.data?.summary.rule_health_computed_at ?? null;

  const needle = q.trim().toLowerCase();
  const shown = all.filter((r) => {
    if (category && r.category !== category) return false;
    if (level && r.evidence_level !== level) return false;
    if (actor && r.acted_by !== actor) return false;
    if (tier && r.tier !== tier) return false;
    if (needle && !`${r.title} ${r.body} ${r.why} ${r.key}`.toLowerCase().includes(needle))
      return false;
    return true;
  });
  const groups = CATEGORY_ORDER.map((c) => ({
    category: c,
    rules: shown.filter((r) => r.category === c),
  })).filter((g) => g.rules.length > 0);
  const filtered = Boolean(needle || category || level || actor || tier);

  if (playbook.isPending) {
    return (
      <div className={shared.loading} role="status" aria-label={t("app.loading")}>
        <Skeleton variant="text" lines={4} />
        <Skeleton variant="text" lines={4} />
      </div>
    );
  }
  if (playbook.isError && !playbook.data) {
    return (
      <Banner
        tone="danger"
        action={
          <Button size="sm" onClick={() => void playbook.refetch()}>
            {t("playbook.retry")}
          </Button>
        }
      >
        {t("playbook.loadFailed")}
      </Banner>
    );
  }

  return (
    <div className={shared.stack}>
      <div className={shared.row}>
        <p className={shared.muted}>
          {t("playbook.versionRules", {
            number: playbook.data.version.number,
            count: playbook.data.rule_count,
          })}
        </p>
        {healthAt && (
          <p className={shared.muted} title={formatDateTime(healthAt)}>
            {t("playbook.rules.healthComputed", { when: formatRelative(healthAt) })}
          </p>
        )}
        {isAdmin ? (
          <Button
            variant="secondary"
            icon={<Plus aria-hidden="true" />}
            onClick={() => setDialog({})}
          >
            {t("playbook.rules.add")}
          </Button>
        ) : (
          <p className={shared.muted}>{t("playbook.rules.adminOnlyReason")}</p>
        )}
      </div>

      <p className={shared.muted}>{t("playbook.tier.explain")}</p>

      <search className={s.filters}>
        <Field label={t("playbook.rules.search")} className={s.search}>
          <TextInput
            type="search"
            prefix={<Search aria-hidden="true" size={16} />}
            value={q}
            placeholder={t("playbook.rules.searchPlaceholder")}
            onChange={(e) => setQ(e.target.value)}
          />
        </Field>
        <Field label={t("playbook.rules.filterCategory")} className={s.filter}>
          <Select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">{t("playbook.rules.allCategories")}</option>
            {RULE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {categoryLabel(c)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("playbook.rules.filterLevel")} className={s.filter}>
          <Select value={level} onChange={(e) => setLevel(e.target.value)}>
            <option value="">{t("playbook.rules.allLevels")}</option>
            {EVIDENCE_LEVELS.map((l: EvidenceLevel) => (
              <option key={l} value={l}>
                {t(`playbook.evidenceLevel.${l}` as MessageKey)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("playbook.rules.filterTier")} className={s.filter}>
          <Select value={tier} onChange={(e) => setTier(e.target.value)}>
            <option value="">{t("playbook.rules.allTiers")}</option>
            {RULE_TIERS.map((x) => (
              <option key={x} value={x}>
                {t(`playbook.tier.${x}` as MessageKey)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("playbook.rules.filterActor")} className={s.filter}>
          <Select value={actor} onChange={(e) => setActor(e.target.value)}>
            <option value="">{t("playbook.rules.allActors")}</option>
            {RULE_ACTORS.map((a) => (
              <option key={a} value={a}>
                {actorLabel(a)}
              </option>
            ))}
          </Select>
        </Field>
        {filtered && (
          <Button
            variant="quiet"
            onClick={() => {
              setActor("");
              setTier("");
              setQ("");
              setCategory("");
              setLevel("");
            }}
          >
            {t("playbook.rules.clear")}
          </Button>
        )}
        <span className={`${shared.muted} ${s.count}`} aria-live="polite">
          {t("playbook.rules.count", {
            shown: formatNumber(shown.length),
            total: formatNumber(all.length),
          })}
        </span>
      </search>

      {all.length === 0 ? (
        <EmptyState title={t("playbook.rules.empty.title")}>
          {t("playbook.rules.empty.body")}
        </EmptyState>
      ) : shown.length === 0 ? (
        <EmptyState title={t("playbook.rules.noMatch.title")}>
          {t("playbook.rules.noMatch.body")}
        </EmptyState>
      ) : (
        groups.map((g) => (
          <section key={g.category} className={s.group} aria-label={categoryLabel(g.category)}>
            <h3 className={s.groupTitle}>{categoryLabel(g.category)}</h3>
            <ul className={s.rules} aria-label={categoryLabel(g.category)}>
              {g.rules.map((r) => (
                <RuleItem
                  key={r.id}
                  rule={r}
                  health={health.get(r.key)}
                  windowDays={windowDays}
                  isAdmin={isAdmin}
                  onEdit={() => setDialog({ rule: r })}
                  onRetire={() => {
                    setRetireNote("");
                    setRetiring(r);
                  }}
                />
              ))}
            </ul>
          </section>
        ))
      )}

      {playbook.data.not_enforced.length > 0 && (
        <section className={s.group} aria-labelledby="not-enforced">
          <h3 id="not-enforced" className={s.groupTitle}>
            {t("playbook.notEnforced.title")}
          </h3>
          <p className={shared.muted}>{t("playbook.notEnforced.help")}</p>
          <ul className={s.rules}>
            {playbook.data.not_enforced.map((item) => (
              <li key={item.claim} className={s.rule}>
                <div className={s.main}>
                  <h4 className={s.title}>{item.claim}</h4>
                  {item.why && <p className={s.body}>{item.why}</p>}
                  {item.sources.length > 0 && (
                    <ul className={s.srcList}>
                      {item.sources.map((src) => (
                        <li key={src.url}>
                          <Link to={src.url} external>
                            {src.title || src.url}
                          </Link>
                          {src.accessed && (
                            <span className={shared.muted}>
                              {" "}
                              {t("playbook.rules.accessed", { date: formatDate(src.accessed) })}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {dialog && (
        <RuleDialog
          rule={dialog.rule}
          takenKeys={new Set(all.map((r) => r.key))}
          onClose={() => setDialog(null)}
        />
      )}

      <ConfirmDialog
        open={retiring !== null}
        onOpenChange={(o) => {
          if (!o) setRetiring(null);
        }}
        title={t("playbook.retire.title")}
        description={t("playbook.retire.body", { title: retiring?.title ?? "" })}
        confirmLabel={t("playbook.retire.confirm")}
        danger
        onConfirm={async () => {
          if (!retiring) return;
          try {
            const res = await retireRule.mutateAsync({
              id: retiring.id,
              ...(retireNote.trim() ? { note: retireNote.trim() } : {}),
            });
            toast.show({
              tone: "success",
              title: t("playbook.rule.retiredToast", { number: res.version?.number ?? 0 }),
            });
          } catch (err) {
            showError(err, { title: t("playbook.retire.failed") });
            throw err;
          }
        }}
      >
        <Field label={t("playbook.retire.note")} optional>
          <TextInput
            value={retireNote}
            maxLength={1000}
            onChange={(e) => setRetireNote(e.target.value)}
          />
        </Field>
      </ConfirmDialog>
    </div>
  );
}
