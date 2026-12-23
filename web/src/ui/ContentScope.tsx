import type { ElementType, ReactNode } from "react";
import s from "./ContentScope.module.css";
import { cx } from "./cx.js";

const RTL_LANGS = new Set([
  "ar",
  "arc",
  "ckb",
  "dv",
  "fa",
  "ha",
  "he",
  "iw",
  "ks",
  "ku",
  "ps",
  "sd",
  "ug",
  "ur",
  "yi",
]);

/** Text direction for a BCP 47 tag ("he", "ar-EG" are rtl). */
export function directionOf(lang: string): "ltr" | "rtl" {
  const base = lang.toLowerCase().split(/[-_]/)[0] ?? "";
  return RTL_LANGS.has(base) ? "rtl" : "ltr";
}

export type ContentScopeProps = {
  /** BCP 47 language of the content, for example "en", "he", "ar-EG". */
  lang: string;
  /** Defaults to the direction of `lang`. */
  dir?: "ltr" | "rtl" | "auto";
  /** Apply article typography (serif, reading measure, heading rhythm). */
  prose?: boolean;
  as?: ElementType;
  className?: string;
  children: ReactNode;
};

/**
 * Wraps any region that shows article content (titles, drafts, excerpts, keywords) so the
 * browser gets the right language and direction. The interface around it stays English, ltr.
 * Inside, use logical CSS properties only; `prose` styles already do.
 */
export function ContentScope({
  lang,
  dir,
  prose = false,
  as: Tag = "div",
  className,
  children,
}: ContentScopeProps) {
  return (
    <Tag
      lang={lang}
      dir={dir ?? directionOf(lang)}
      className={cx(s.scope, prose && s.prose, className)}
    >
      {children}
    </Tag>
  );
}
