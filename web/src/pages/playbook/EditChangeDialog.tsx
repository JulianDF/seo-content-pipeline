import { RULE_TIERS, type RuleTier } from "@scp/shared";
import { type FormEvent, useId, useState } from "react";
import { type MessageKey, t } from "../../i18n/t.js";
import { Button } from "../../ui/Button.js";
import { Dialog, DialogCancel } from "../../ui/Dialog.js";
import { Field } from "../../ui/Field.js";
import { Select } from "../../ui/Select.js";
import { Textarea } from "../../ui/Textarea.js";
import { TextInput } from "../../ui/TextInput.js";
import type { EditedRule } from "./ChangeView.js";
import shared from "./shared.module.css";

/** Edit the proposed wording of one change before accepting it. */
export function EditChangeDialog({
  open,
  onOpenChange,
  initial,
  hasEdit,
  onSave,
  onRevert,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial: EditedRule;
  hasEdit: boolean;
  onSave: (rule: EditedRule) => void;
  onRevert: () => void;
}) {
  const formId = useId();
  const [title, setTitle] = useState(initial.title);
  const [body, setBody] = useState(initial.body);
  const [why, setWhy] = useState(initial.why);
  const [appliesTo, setAppliesTo] = useState(initial.applies_to);
  const [setAsideWhen, setSetAsideWhen] = useState(initial.set_aside_when);
  const [tier, setTier] = useState<RuleTier>(initial.tier);
  const [touched, setTouched] = useState(false);
  const titleBad = title.trim() === "";
  const bodyBad = body.trim() === "";

  function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (titleBad || bodyBad) return;
    onSave({
      title: title.trim(),
      body: body.trim(),
      why: why.trim(),
      applies_to: appliesTo.trim(),
      set_aside_when: setAsideWhen.trim(),
      tier,
    });
    onOpenChange(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("playbook.edit.title")}
      description={t("playbook.edit.description")}
      size="md"
      dismissOnBackdrop={false}
      dirty={
        title !== initial.title ||
        body !== initial.body ||
        why !== initial.why ||
        appliesTo !== initial.applies_to ||
        setAsideWhen !== initial.set_aside_when ||
        tier !== initial.tier
      }
      footer={
        <>
          {hasEdit && (
            <Button
              variant="quiet"
              onClick={() => {
                onRevert();
                onOpenChange(false);
              }}
            >
              {t("playbook.edit.revert")}
            </Button>
          )}
          <DialogCancel>{t("playbook.rule.cancel")}</DialogCancel>
          <Button variant="primary" type="submit" form={formId}>
            {t("playbook.edit.save")}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className={shared.form}>
        <Field
          label={t("playbook.rule.title")}
          error={touched && titleBad ? t("playbook.rule.errorRequired") : undefined}
        >
          <TextInput value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
        </Field>
        <Field
          label={t("playbook.rule.body")}
          help={t("playbook.rule.bodyHelp")}
          error={touched && bodyBad ? t("playbook.rule.errorRequired") : undefined}
        >
          <Textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            minRows={4}
            maxLength={4000}
          />
        </Field>
        <Field label={t("playbook.rule.why")} help={t("playbook.rule.whyHelp")} optional>
          <Textarea
            value={why}
            onChange={(e) => setWhy(e.target.value)}
            minRows={2}
            maxLength={2000}
          />
        </Field>
        <Field
          label={t("playbook.rule.appliesTo")}
          help={t("playbook.rule.appliesToHelp")}
          optional
        >
          <Textarea
            value={appliesTo}
            onChange={(e) => setAppliesTo(e.target.value)}
            minRows={2}
            maxLength={1000}
          />
        </Field>
        <Field
          label={t("playbook.rule.setAsideWhen")}
          help={t("playbook.rule.setAsideWhenHelp")}
          optional
        >
          <Textarea
            value={setAsideWhen}
            onChange={(e) => setSetAsideWhen(e.target.value)}
            minRows={2}
            maxLength={1000}
          />
        </Field>
        <Field label={t("playbook.rule.tier")} help={t("playbook.rule.tierHelp")}>
          <Select value={tier} onChange={(e) => setTier(e.target.value as RuleTier)}>
            {RULE_TIERS.map((x) => (
              <option key={x} value={x}>
                {t(`playbook.tier.${x}` as MessageKey)}
              </option>
            ))}
          </Select>
        </Field>
      </form>
    </Dialog>
  );
}
