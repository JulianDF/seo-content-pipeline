import { cx } from "./cx.js";
import s from "./Skeleton.module.css";

export type SkeletonProps = {
  variant?: "text" | "block" | "circle";
  /** Width as a percentage of the container. */
  width?: "25" | "50" | "75" | "100";
  /** Number of text lines. The last one is shorter. Only for variant "text". */
  lines?: number;
  className?: string;
};

/** A quiet placeholder. Hidden from assistive tech: the parent announces that it is loading. */
export function Skeleton({ variant = "text", width = "100", lines = 1, className }: SkeletonProps) {
  if (variant === "text" && lines > 1) {
    const ids = Array.from({ length: lines }, (_, n) => `l${n}`);
    return (
      <span className={cx(s.lines, s[`w${width}`], className)} aria-hidden="true">
        {ids.map((id) => (
          <span key={id} className={cx(s.skeleton, s.text)} />
        ))}
      </span>
    );
  }
  return (
    <span
      className={cx(s.skeleton, s[variant], variant !== "circle" && s[`w${width}`], className)}
      aria-hidden="true"
    />
  );
}
