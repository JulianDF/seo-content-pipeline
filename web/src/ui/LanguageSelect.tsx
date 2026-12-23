import { useMemo } from "react";
import { languageOptions } from "../i18n/languages.js";
import { t } from "../i18n/t.js";
import { Select } from "./Select.js";

export type LanguageSelectProps = {
  /** A BCP 47 tag, or "" for the site's language. */
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
};

/**
 * A language for one idea or article. The first choice, "Site language", means no language of
 * its own. A tag that is not in the list (set through the API) is kept as a choice.
 */
export function LanguageSelect({ value, onChange, disabled }: LanguageSelectProps) {
  const options = useMemo(languageOptions, []);
  const known = value === "" || options.some((o) => o.code === value);
  return (
    <Select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t("common.siteLanguage")}</option>
      {!known && <option value={value}>{value}</option>}
      {options.map((o) => (
        <option key={o.code} value={o.code}>
          {o.name} ({o.code})
        </option>
      ))}
    </Select>
  );
}
