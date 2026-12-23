import {
  EVIDENCE_LEVELS,
  type EvidenceLevel,
  RULE_ACTORS,
  RULE_CATEGORIES,
  RULE_TIERS,
  type RuleActor,
  type RuleCategory,
  type RuleTier,
} from "@scp/shared";
import { type FormEvent, useId, useState } from "react";
import { useApiErrorToast } from "../../api/errors.js";
import { type MessageKey, t } from "../../i18n/t.js";
import { Button } from "../../ui/Button.js";
import { Dialog, DialogCancel } from "../../ui/Dialog.js";
import { Field } from "../../ui/Field.js";
import { Select } from "../../ui/Select.js";
import { Textarea } from "../../ui/Textarea.js";
import { TextInput } from "../../ui/TextInput.js";
import { useToast } from "../../ui/Toast.js";
import { type PlaybookRule, usePlaybookMutations } from "./api.js";
import { actorLabel, categoryLabel, slugifyKey } from "./lib.js";
import shared from "./shared.module.css";

const KEY_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Add a rule by hand (rule undefined) or edit one. Both make a new playbook version. */
export function RuleDialog({
  rule,
  takenKeys,
  onClose,
}: {
  rule?: PlaybookRule | undefined;
  takenKeys: ReadonlySet<string>;
  onClose: () => void;
}) {
  const editing = rule !== undefined;
  const formId = useId();
  const toast = useToast();
  const showError = useApiErrorToast();
  const { createRule, patchRule } = usePlaybookMutations();

  const [title, setTitle] = useState(rule?.title ?? "");
  const [key, setKey] = useState(rule?.key ?? "");
  const [keyTouched, setKeyTouched] = useState(false);
  const [body, setBody] = useState(rule?.body ?? "");
  const [category, setCategory] = useState<RuleCategory>(rule?.category ?? "structure");
  const [actedBy, setActedBy] = useState<RuleActor>(rule?.acted_by ?? "writer");
  const [tier, setTier] = useState<RuleTier>(rule?.tier ?? "should");
  const [personInput, setPersonInput] = useState(rule?.person_input ?? "");
  const [why, setWhy] = useState(rule?.why ?? "");
  const [appliesTo, setAppliesTo] = useState(rule?.applies_to ?? "");
  const [setAsideWhen, setSetAsideWhen] = useState(rule?.set_aside_when ?? "");
  const [level, setLevel] = useState<EvidenceLevel>(
    rule?.evidence_level ?? "practitioner_consensus",
  );
  const [note, setNote] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [nothing, setNothing] = useState(false);

  const keyValue = editing ? rule.key : key;
  const errors = {
    title: title.trim() === "" ? t("playbook.rule.errorRequired") : undefined,
    body: body.trim() === "" ? t("playbook.rule.errorRequired") : undefined,
    key: editing
      ? undefined
      : !KEY_RE.test(keyValue) || keyValue.length < 2 || keyValue.length > 64
        ? t("playbook.rule.errorKey")
        : takenKeys.has(keyValue)
          ? t("playbook.rule.errorKeyTaken")
          : undefined,
  };
  const invalid = Boolean(errors.title || errors.body || errors.key);
  const dirty =
    title !== (rule?.title ?? "") ||
    key !== (rule?.key ?? "") ||
    body !== (rule?.body ?? "") ||
    category !== (rule?.category ?? "structure") ||
    actedBy !== (rule?.acted_by ?? "writer") ||
    tier !== (rule?.tier ?? "should") ||
    personInput !== (rule?.person_input ?? "") ||
    why !== (rule?.why ?? "") ||
    appliesTo !== (rule?.applies_to ?? "") ||
    setAsideWhen !== (rule?.set_aside_when ?? "") ||
    level !== (rule?.evidence_level ?? "practitioner_consensus") ||
    note !== "";

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    setNothing(false);
    if (invalid) return;
    const noteValue = note.trim();
    setBusy(true);
    try {
      if (!editing) {
        const res = await createRule.mutateAsync({
          key: keyValue,
          title: title.trim(),
          body: body.trim(),
          category,
          acted_by: actedBy,
          tier,
          person_input: personInput.trim(),
          why: why.trim(),
          applies_to: appliesTo.trim(),
          set_aside_when: setAsideWhen.trim(),
          evidence_level: level,
          sources: [],
          evidence: {},
          ...(noteValue ? { note: noteValue } : {}),
        });
        toast.show({
          tone: "success",
          title: t("playbook.rule.added", { number: res.version?.number ?? 0 }),
        });
      } else {
        const set: Record<string, unknown> = {};
        if (title.trim() !== rule.title) set.title = title.trim();
        if (body.trim() !== rule.body) set.body = body.trim();
        if (category !== rule.category) set.category = category;
        if (actedBy !== rule.acted_by) set.acted_by = actedBy;
        if (tier !== rule.tier) set.tier = tier;
        if (personInput.trim() !== rule.person_input) set.person_input = personInput.trim();
        if (why.trim() !== rule.why) set.why = why.trim();
        if (appliesTo.trim() !== rule.applies_to) set.applies_to = appliesTo.trim();
        if (setAsideWhen.trim() !== rule.set_aside_when) set.set_aside_when = setAsideWhen.trim();
        if (level !== rule.evidence_level) set.evidence_level = level;
        if (Object.keys(set).length === 0) {
          setNothing(true);
          setBusy(false);
          return;
        }
        const res = await patchRule.mutateAsync({
          id: rule.id,
          set: { ...set, ...(noteValue ? { note: noteValue } : {}) },
        });
        toast.show({
          tone: "success",
          title: t("playbook.rule.saved", { number: res.version?.number ?? 0 }),
        });
      }
      onClose();
    } catch (err) {
      showError(err, { title: t("playbook.rule.saveFailed") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={editing ? t("playbook.rule.editTitle") : t("playbook.rule.addTitle")}
      description={editing ? t("playbook.rule.editDescription") : t("playbook.rule.addDescription")}
      size="lg"
      dismissOnBackdrop={false}
      busy={busy}
      dirty={dirty}
      footer={
        <>
          <DialogCancel>{t("playbook.rule.cancel")}</DialogCancel>
          <Button variant="primary" type="submit" form={formId} loading={busy}>
            {editing ? t("playbook.rule.save") : t("playbook.rule.saveAdd")}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(e) => void submit(e)} noValidate className={shared.form}>
        <Field
          label={t("playbook.rule.title")}
          help={t("playbook.rule.titleHelp")}
          error={submitted ? errors.title : undefined}
        >
          <TextInput
            value={title}
            maxLength={200}
            onChange={(e) => {
              setTitle(e.target.value);
              if (!editing && !keyTouched) setKey(slugifyKey(e.target.value));
            }}
          />
        </Field>
        {editing ? (
          <p className={shared.mono}>{t("playbook.rules.keyLabel", { key: rule.key })}</p>
        ) : (
          <Field
            label={t("playbook.rule.key")}
            help={t("playbook.rule.keyHelp")}
            error={submitted ? errors.key : undefined}
          >
            <TextInput
              mono
              value={key}
              maxLength={64}
              onChange={(e) => {
                setKeyTouched(true);
                setKey(e.target.value);
              }}
            />
          </Field>
        )}
        <Field
          label={t("playbook.rule.body")}
          help={t("playbook.rule.bodyHelp")}
          error={submitted ? errors.body : undefined}
        >
          <Textarea
            value={body}
            minRows={4}
            maxLength={4000}
            onChange={(e) => setBody(e.target.value)}
          />
        </Field>
        <Field label={t("playbook.rule.category")}>
          <Select value={category} onChange={(e) => setCategory(e.target.value as RuleCategory)}>
            {RULE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {categoryLabel(c)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("playbook.rule.actedBy")} help={t("playbook.rule.actedByHelp")}>
          <Select value={actedBy} onChange={(e) => setActedBy(e.target.value as RuleActor)}>
            {RULE_ACTORS.map((a) => (
              <option key={a} value={a}>
                {actorLabel(a)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("playbook.rule.tier")} help={t("playbook.rule.tierHelp")}>
          <Select value={tier} onChange={(e) => setTier(e.target.value as RuleTier)}>
            {RULE_TIERS.map((x) => (
              <option key={x} value={x}>
                {t(`playbook.tier.${x}` as MessageKey)}
              </option>
            ))}
          </Select>
          <p className={shared.muted}>{t(`playbook.tier.${tier}.what` as MessageKey)}</p>
        </Field>
        <Field
          label={t("playbook.rule.personInput")}
          help={t("playbook.rule.personInputHelp")}
          optional
        >
          <Textarea
            value={personInput}
            minRows={2}
            maxLength={500}
            onChange={(e) => setPersonInput(e.target.value)}
          />
        </Field>
        <Field label={t("playbook.rule.why")} help={t("playbook.rule.whyHelp")} optional>
          <Textarea
            value={why}
            minRows={3}
            maxLength={2000}
            onChange={(e) => setWhy(e.target.value)}
          />
        </Field>
        <Field
          label={t("playbook.rule.appliesTo")}
          help={t("playbook.rule.appliesToHelp")}
          optional
        >
          <Textarea
            value={appliesTo}
            minRows={2}
            maxLength={1000}
            onChange={(e) => setAppliesTo(e.target.value)}
          />
        </Field>
        <Field
          label={t("playbook.rule.setAsideWhen")}
          help={t("playbook.rule.setAsideWhenHelp")}
          optional
        >
          <Textarea
            value={setAsideWhen}
            minRows={2}
            maxLength={1000}
            onChange={(e) => setSetAsideWhen(e.target.value)}
          />
        </Field>
        <Field label={t("playbook.rule.evidenceLevel")} help={t("playbook.rule.evidenceLevelHelp")}>
          <Select value={level} onChange={(e) => setLevel(e.target.value as EvidenceLevel)}>
            {EVIDENCE_LEVELS.map((l) => (
              <option key={l} value={l}>
                {t(`playbook.evidenceLevel.${l}` as MessageKey)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("playbook.rule.note")} help={t("playbook.rule.noteHelp")} optional>
          <TextInput value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {nothing && (
          <p className={shared.muted} role="status">
            {t("playbook.rule.unchanged")}
          </p>
        )}
      </form>
    </Dialog>
  );
}
