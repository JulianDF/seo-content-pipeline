import type { ReactNode } from "react";
import { cx } from "./cx.js";
import { Robot } from "./Robot.js";
import type { RobotRole } from "./robotSteps.js";
import s from "./StatusDot.module.css";
import type { Tone } from "./tone.js";

export type StatusDotProps = {
  tone: Tone;
  /** The status word. Required: colour alone never carries meaning. */
  children: ReactNode;
  /** Animated ring for "in progress" states (static under reduced motion). */
  pulse?: boolean;
  /** Hollow dot for "not started" or "draft" states. */
  hollow?: boolean;
  /** The AI at work, shown as a moving robot in place of the dot. */
  robot?: RobotRole | null;
  className?: string;
};

/** A small dot plus a word, for statuses in rows, headers and lists. */
export function StatusDot({ tone, children, pulse, hollow, robot, className }: StatusDotProps) {
  return (
    <span className={cx(s.status, className)} data-tone={tone}>
      {robot ? (
        <Robot as={robot} state="working" className={s.robot} />
      ) : (
        <span className={cx(s.dot, pulse && s.pulse, hollow && s.hollow)} aria-hidden="true" />
      )}
      <span className={s.word}>{children}</span>
    </span>
  );
}
