import { forwardRef, type KeyboardEvent, type ReactNode, useRef } from "react";
import { Button, type ButtonProps } from "./Button.js";
import { cx } from "./cx.js";
import s from "./ToggleGroup.module.css";

export type ToggleButtonProps = Omit<ButtonProps, "variant" | "aria-pressed"> & {
  pressed: boolean;
};

/** A button that is on or off (aria-pressed). Pressed looks like a raised secondary button. */
export const ToggleButton = forwardRef<HTMLButtonElement, ToggleButtonProps>(function ToggleButton(
  { pressed, ...rest },
  ref,
) {
  return (
    <Button ref={ref} variant={pressed ? "secondary" : "quiet"} aria-pressed={pressed} {...rest} />
  );
});

export type ToggleOption<V extends string> = {
  value: V;
  label: ReactNode;
  disabled?: boolean;
};

export type ToggleGroupProps<V extends string> = {
  /** Accessible name of the group. */
  label: string;
  options: ReadonlyArray<ToggleOption<V>>;
  /** The pressed option. */
  value: V;
  onValueChange: (value: V) => void;
  size?: "sm" | "md";
  className?: string;
};

/**
 * A row of ToggleButtons where exactly one is pressed (a view or period switch). One tab stop:
 * Tab enters on the pressed option, arrow keys move focus (Home and End jump), Space or Enter
 * presses the focused option. Use Tabs for panels and RadioGroup for form values.
 */
export function ToggleGroup<V extends string>({
  label,
  options,
  value,
  onValueChange,
  size = "md",
  className,
}: ToggleGroupProps<V>) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const enabled = options.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const current = refs.current.indexOf(document.activeElement as HTMLButtonElement);
    if (current < 0 || enabled.length === 0) return;
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const pos = enabled.indexOf(current);
    let next: number | undefined;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      const step = e.key === "ArrowRight" && rtl ? -1 : 1;
      next = enabled[(pos + step + enabled.length) % enabled.length];
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      const step = e.key === "ArrowLeft" && rtl ? 1 : -1;
      next = enabled[(pos + step + enabled.length) % enabled.length];
    } else if (e.key === "Home") next = enabled[0];
    else if (e.key === "End") next = enabled[enabled.length - 1];
    if (next === undefined) return;
    e.preventDefault();
    refs.current[next]?.focus();
  }

  const pressedIndex = options.findIndex((o) => o.value === value);
  const tabStop = pressedIndex >= 0 && !options[pressedIndex]?.disabled ? pressedIndex : enabled[0];

  return (
    // biome-ignore lint/a11y/useSemanticElements: a button group, not a form fieldset
    <div role="group" aria-label={label} className={cx(s.group, className)} onKeyDown={onKeyDown}>
      {options.map((o, i) => (
        <ToggleButton
          key={o.value}
          ref={(el) => {
            refs.current[i] = el;
          }}
          size={size}
          pressed={o.value === value}
          disabled={o.disabled}
          tabIndex={i === tabStop ? 0 : -1}
          onClick={() => onValueChange(o.value)}
        >
          {o.label}
        </ToggleButton>
      ))}
    </div>
  );
}
