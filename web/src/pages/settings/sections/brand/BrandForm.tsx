import {
  BRAND_NAME_MAX,
  type BrandDto,
  brandNameSchema,
  brandSchema,
  checkAccent,
  HEX_COLOR,
} from "@scp/shared/brand";
import { useState } from "react";
import { api } from "../../../../api/client.js";
import { useUnsaved } from "../../../../hooks/useUnsaved.js";
import { t } from "../../../../i18n/t.js";
import { Button } from "../../../../ui/Button.js";
import { Field } from "../../../../ui/Field.js";
import { TextInput } from "../../../../ui/TextInput.js";
import { useToast } from "../../../../ui/Toast.js";
import { Group, useAction } from "../../common.js";
import { AccentPreview } from "./AccentPreview.js";
import s from "./brand.module.css";
import { useBrandCommit } from "./useBrandCommit.js";

/** Name and accent, with the live preview. */
export function BrandForm({ brand }: { brand: BrandDto }) {
  // Null until something is changed, so the fields follow what is stored.
  const [editedName, setName] = useState<string | null>(null);
  const [editedAccent, setAccent] = useState<string | null>(null);
  const name = editedName ?? brand.name;
  const accent = editedAccent ?? brand.accent;
  const { run, pending } = useAction();
  const commit = useBrandCommit();
  const toast = useToast();

  const nameResult = brandNameSchema.safeParse(name);
  const accentValid = HEX_COLOR.test(accent);
  // The colour picker only takes a full colour, so a half-typed one leaves it on the saved one.
  const nativeColor = accentValid ? accent.toLowerCase() : brand.accent;
  const accentOk = accentValid && checkAccent(accent).ok;
  const dirty = name !== brand.name || accent.toLowerCase() !== brand.accent;
  useUnsaved(dirty);
  const canSave = dirty && nameResult.success && accentOk;

  async function save() {
    if (!nameResult.success) return;
    const res = await run(
      async () => {
        await api.put(
          "/api/brand",
          { name: nameResult.data, accent: accent.toLowerCase() },
          brandSchema,
        );
        await commit();
        setName(null);
        setAccent(null);
      },
      { title: t("settings.brand.saveFailed") },
    );
    if (res.ok) toast.show({ tone: "success", title: t("settings.brand.saved") });
  }

  return (
    <>
      <Group
        id="identity"
        title={t("settings.brand.identity")}
        description={t("settings.brand.identity.description")}
      >
        <form
          className={s.form}
          onSubmit={(e) => {
            e.preventDefault();
            if (canSave) void save();
          }}
        >
          <Field
            label={t("settings.brand.name")}
            help={t("settings.brand.name.help")}
            error={nameResult.success ? undefined : nameResult.error.issues[0]?.message}
            aside={
              <span className={s.count}>
                {t("settings.brand.name.count", { count: name.trim().length })}
              </span>
            }
            required
          >
            <TextInput
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={BRAND_NAME_MAX + 20}
              autoComplete="off"
            />
          </Field>
          <Field
            label={t("settings.brand.accent")}
            help={t("settings.brand.accent.help")}
            error={accentValid ? undefined : t("settings.brand.accent.invalid")}
            required
          >
            <div className={s.colorRow}>
              <input
                type="color"
                className={s.colorInput}
                aria-label={t("settings.brand.accent.pick")}
                value={nativeColor}
                onChange={(e) => setAccent(e.target.value)}
              />
              <TextInput
                mono
                value={accent}
                onChange={(e) => setAccent(e.target.value.trim())}
                spellCheck={false}
                autoComplete="off"
                maxLength={7}
                className={s.hexInput}
              />
            </div>
          </Field>
          <div>
            <Button type="submit" variant="primary" loading={pending} disabled={!canSave}>
              {t("settings.brand.save")}
            </Button>
          </div>
        </form>
      </Group>
      <Group
        id="preview"
        title={t("settings.brand.preview")}
        description={t("settings.brand.preview.description")}
      >
        <AccentPreview accent={accent} />
      </Group>
    </>
  );
}
