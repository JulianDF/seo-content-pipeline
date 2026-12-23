import { type KeyboardEvent, type ReactNode, useRef } from "react";
import s from "./ChipGroup.module.css";
import { cx } from "./cx.js";

export type Chip<V extends string> = { value: V; label: ReactNode; disabled?: boolean };

export type ChipGroupProps<V extends string> = {
  /** Accessible name of the group, for example "Reason". */
  label: string;
  chips: ReadonlyArray<Chip<V>>;
  /** The chosen chip, or null for none. */
  value: V | null;
  onValueChange: (value: V | null) => void;
  /** Pressing the chosen chip again clears the choice. Default true. */
  clearable?: boolean;
  /** Focus the group when it mounts (the chosen chip, else the first). For quick-pick dialogs. */
  autoFocus?: boolean;
  className?: string;
};

/**
 * Single choice among a few short phrases, shown as chips (quick reasons, presets). Behaves as
 * a radio group: one tab stop, arrow keys move and choose, Home and End jump, Space chooses.
 * The choice is also shown with a check mark, not only colour.
 */
export function ChipGroup<V extends string>({
  label,
  chips,
  value,
  onValueChange,
  clearable = true,
  autoFocus = false,
  className,
}: ChipGroupProps<V>) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const enabled = chips.map((c, i) => (c.disabled ? -1 : i)).filter((i) => i >= 0);
  const chosen = chips.findIndex((c) => c.value === value);
  const tabStop = chosen >= 0 && !chips[chosen]?.disabled ? chosen : enabled[0];

  function move(to: number | undefined) {
    if (to === undefined) return;
    refs.current[to]?.focus();
    const chip = chips[to];
    if (chip) onValueChange(chip.value);
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const current = refs.current.indexOf(document.activeElement as HTMLButtonElement);
    if (current < 0 || enabled.length === 0) return;
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const pos = enabled.indexOf(current);
    const at = (step: number) => enabled[(pos + step + enabled.length) % enabled.length];
    if (e.key === "ArrowDown" || (e.key === "ArrowRight" && !rtl) || (e.key === "ArrowLeft" && rtl))
      move(at(1));
    else if (
      e.key === "ArrowUp" ||
      (e.key === "ArrowLeft" && !rtl) ||
      (e.key === "ArrowRight" && rtl)
    )
      move(at(-1));
    else if (e.key === "Home") move(enabled[0]);
    else if (e.key === "End") move(enabled[enabled.length - 1]);
    else return;
    e.preventDefault();
  }

  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cx(s.group, className)}
      onKeyDown={onKeyDown}
    >
      {chips.map((c, i) => {
        const on = c.value === value;
        return (
          // biome-ignore lint/a11y/useSemanticElements: chip with radio semantics and roving focus
          <button
            key={c.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={c.disabled}
            tabIndex={i === tabStop ? 0 : -1}
            // biome-ignore lint/a11y/noAutofocus: opt-in, for dialogs whose first action is this choice
            autoFocus={autoFocus && i === tabStop}
            className={s.chip}
            data-on={on || undefined}
            onClick={() => onValueChange(on && clearable ? null : c.value)}
          >
            {on && <span aria-hidden="true">{"\u2713"}</span>}
            {c.label}
          </button>
        );
      })}
    </div>
  );
}
