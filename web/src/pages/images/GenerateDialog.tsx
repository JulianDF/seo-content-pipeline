import { useState } from "react";
import { api } from "../../api/client.js";
import { qk } from "../../api/keys.js";
import { t } from "../../i18n/t.js";
import { Button } from "../../ui/Button.js";
import { Dialog } from "../../ui/Dialog.js";
import { Field } from "../../ui/Field.js";
import { Select } from "../../ui/Select.js";
import { Textarea } from "../../ui/Textarea.js";
import { JobRunner } from "../settings/JobRunner.js";
import s from "./images.module.css";
import { jobStartSchema } from "./schemas.js";

const SIZES = ["1536x1024", "1024x1024", "1024x1536"] as const;

export function GenerateDialog({
  open,
  onClose,
  model,
}: {
  open: boolean;
  onClose: () => void;
  model: string | null;
}) {
  const [prompt, setPrompt] = useState("");
  const [size, setSize] = useState<(typeof SIZES)[number]>("1536x1024");
  const [touched, setTouched] = useState(false);
  const tooShort = prompt.trim().length < 3;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t("images.generate.title")}
      description={t("images.generate.description", { model: model ?? "" })}
      dismissOnBackdrop={false}
      footer={<Button onClick={onClose}>{t("common.close")}</Button>}
    >
      <div className={s.stack}>
        <Field
          label={t("images.generate.prompt")}
          help={t("images.generate.prompt.help")}
          error={touched && tooShort ? t("images.generate.prompt.short") : undefined}
        >
          <Textarea
            minRows={3}
            maxRows={8}
            maxLength={2000}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
        </Field>
        <Field label={t("images.generate.size")}>
          <Select value={size} onChange={(e) => setSize(e.target.value as (typeof SIZES)[number])}>
            <option value="1536x1024">{t("images.generate.size.landscape")}</option>
            <option value="1024x1024">{t("images.generate.size.square")}</option>
            <option value="1024x1536">{t("images.generate.size.portrait")}</option>
          </Select>
        </Field>
        <p className={s.rowSub}>{t("images.generate.cost")}</p>
        <JobRunner
          trackKey="images:generate"
          title={t("images.generate.job")}
          invalidate={[qk.images.all()]}
          actions={[
            {
              id: "generate",
              label: t("images.generate.submit"),
              variant: "primary",
              start: async () => {
                setTouched(true);
                if (tooShort) throw new Error(t("images.generate.prompt.short"));
                return (
                  await api.post(
                    "/api/images/generate",
                    { prompt: prompt.trim(), size },
                    jobStartSchema,
                  )
                ).job.id;
              },
            },
          ]}
        />
        <p className={s.rowSub}>{t("images.generate.after")}</p>
      </div>
    </Dialog>
  );
}
