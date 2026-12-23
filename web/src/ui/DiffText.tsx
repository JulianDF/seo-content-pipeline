import { diffWordsWithSpace } from "diff";
import { Fragment, useMemo } from "react";
import { t } from "../i18n/t.js";
import { cx } from "./cx.js";
import s from "./DiffText.module.css";

export type DiffTextProps = {
  before: string;
  after: string;
  /** For "html", both strings are converted to plain text first. HTML is never injected. */
  format?: "text" | "html";
  /** "inline" shows insertions and deletions; "after" shows the result with insertions marked. */
  mode?: "inline" | "after";
  className?: string;
};

const BLOCKS = "p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,td";

function htmlToText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const blocks = Array.from(doc.body.querySelectorAll(BLOCKS)).filter(
    (el) => !el.querySelector(BLOCKS),
  );
  if (blocks.length === 0) return (doc.body.textContent ?? "").trim();
  return blocks
    .map((el) => (el.textContent ?? "").trim())
    .filter(Boolean)
    .join("\n\n");
}

function countWords(text: string): number {
  return text.match(/\S+/g)?.length ?? 0;
}

/** A word-level diff between two texts. Inherits the font of its container. */
export function DiffText({
  before,
  after,
  format = "text",
  mode = "inline",
  className,
}: DiffTextProps) {
  const { parts, inserted, deleted } = useMemo(() => {
    const a = format === "html" ? htmlToText(before) : before;
    const b = format === "html" ? htmlToText(after) : after;
    const changes = diffWordsWithSpace(a, b);
    let offset = 0;
    let ins = 0;
    let del = 0;
    const out = changes.map((c) => {
      const id = `${offset}-${c.added ? "i" : c.removed ? "d" : "s"}`;
      offset += c.value.length;
      if (c.added) ins += countWords(c.value);
      if (c.removed) del += countWords(c.value);
      return { id, value: c.value, kind: c.added ? "ins" : c.removed ? "del" : "same" } as const;
    });
    return { parts: out, inserted: ins, deleted: del };
  }, [before, after, format]);

  const insLabel = t("diff.inserted");
  const delLabel = t("diff.deleted");
  const unchanged = inserted === 0 && deleted === 0;

  return (
    <div className={cx(s.root, className)}>
      <p className={s.summary}>
        {unchanged ? t("diff.noChanges") : t("diff.summary", { inserted, deleted })}
      </p>
      <div className={s.text}>
        {parts.map((p) => {
          if (p.kind === "same") return <Fragment key={p.id}>{p.value}</Fragment>;
          if (p.kind === "del") {
            if (mode === "after") return null;
            return (
              <del key={p.id} className={s.del}>
                <span className="visually-hidden">{delLabel}: </span>
                {p.value}
                <span className="visually-hidden">
                  {" "}
                  ({t("diff.end", { what: delLabel.toLowerCase() })})
                </span>
              </del>
            );
          }
          return (
            <ins key={p.id} className={s.ins}>
              <span className="visually-hidden">{insLabel}: </span>
              {p.value}
              <span className="visually-hidden">
                {" "}
                ({t("diff.end", { what: insLabel.toLowerCase() })})
              </span>
            </ins>
          );
        })}
      </div>
    </div>
  );
}
