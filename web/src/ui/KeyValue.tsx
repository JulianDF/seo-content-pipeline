import type { ReactNode } from "react";
import { cx } from "./cx.js";
import s from "./KeyValue.module.css";

export type KeyValueItem = { label: string; value: ReactNode; mono?: boolean };

export type KeyValueProps = {
  items: ReadonlyArray<KeyValueItem>;
  layout?: "columns" | "stacked";
  className?: string;
};

/** A definition list of labels and values. Columns collapse to stacked in narrow containers. */
export function KeyValue({ items, layout = "columns", className }: KeyValueProps) {
  return (
    <div className={cx(s.container, className)}>
      <dl className={s.list} data-layout={layout}>
        {items.map((item) => (
          <div key={item.label} className={s.group}>
            <dt className={s.label}>{item.label}</dt>
            <dd className={cx(s.value, item.mono && s.mono)}>{item.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
