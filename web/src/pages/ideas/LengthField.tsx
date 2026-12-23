import { TARGET_WORDS_MAX, TARGET_WORDS_MIN } from "@scp/shared/articles";
import { formatNumber, t } from "../../i18n/t.js";
import { Field } from "../../ui/Field.js";
import { TextInput } from "../../ui/TextInput.js";

/** The text of a length field as a number: null when empty, undefined when not valid. */
export function parseLength(text: string): number | null | undefined {
  const raw = text.trim();
  if (raw === "") return null;
  if (!/^\d+$/.test(raw)) return undefined;
  const n = Number(raw);
  return n >= TARGET_WORDS_MIN && n <= TARGET_WORDS_MAX ? n : undefined;
}

/** Target length in words for the writer. Empty means the default in Settings, Writing. */
export function LengthField({
  value,
  onChange,
  invalid,
}: {
  value: string;
  onChange: (text: string) => void;
  invalid: boolean;
}) {
  return (
    <Field
      label={t("ideas.length.label")}
      help={t("ideas.length.help", {
        min: formatNumber(TARGET_WORDS_MIN),
        max: formatNumber(TARGET_WORDS_MAX),
      })}
      error={
        invalid
          ? t("ideas.length.invalid", {
              min: formatNumber(TARGET_WORDS_MIN),
              max: formatNumber(TARGET_WORDS_MAX),
            })
          : undefined
      }
      optional
    >
      <TextInput
        inputMode="numeric"
        value={value}
        maxLength={5}
        suffix={t("ideas.length.unit")}
        onChange={(e) => onChange(e.target.value.replaceAll(/\D/g, ""))}
      />
    </Field>
  );
}
