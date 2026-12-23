import type { ReactNode } from "react";
import { cx } from "./cx.js";
import s from "./Robot.module.css";
import type { RobotRole } from "./robotSteps.js";

export type RobotState = "idle" | "working" | "done" | "failed" | "waiting";

export type RobotProps = {
  /** What the AI does: it decides the tool the robot holds. */
  as: RobotRole;
  /** idle: standing still, for labels and buttons. The others follow the states of a step. */
  state?: RobotState;
  /** text: as large as an icon and in the colour of the text (buttons). sm 24px, lg 56px. */
  size?: "text" | "sm" | "lg";
  className?: string;
};

/** The tool at the robot's side, drawn in the free column at the right of the 24 by 24 grid. */
const TOOL: Record<RobotRole, ReactNode> = {
  writer: (
    <g data-tool="writer">
      <path d="M18.2 9.5h3.6v8.7L20 21.6l-1.8-3.4z" />
      <path className={s.cut} d="M18.2 12h3.6" />
    </g>
  ),
  seo: (
    <g data-tool="seo">
      <circle className={s.line} cx="20.4" cy="12.8" r="2.6" />
      <path className={s.line} d="M20.4 15.8V21" />
    </g>
  ),
  images: (
    <g data-tool="images">
      <path className={s.line} d="M18 11.8h5v7h-5z" />
      <path d="M18 18.8 20 15l1.3 1.8.6-.8 1.1 2.8z" />
    </g>
  ),
  editor: (
    <g data-tool="editor">
      <path d="M18.4 8.8h3.2v8.4h-3.2z" />
      <path d="M19 18h2l-1 3.6z" />
      <path className={s.cut} d="M20 9.6v4" />
    </g>
  ),
  researcher: (
    <g data-tool="researcher">
      <path d="M17.8 11.6h4.8a.6.6 0 0 1 .6.6v7.2a.6.6 0 0 1-.6.6h-4.8z" />
      <path className={s.cut} d="M19.3 11.6V20M20.7 14.2h1.2" />
    </g>
  ),
  plain: null,
};

const EYES: Record<RobotState, ReactNode> = {
  idle: (
    <>
      <circle cx="6.3" cy="10.2" r="1.35" />
      <circle cx="11.7" cy="10.2" r="1.35" />
    </>
  ),
  working: (
    <>
      <circle cx="6.3" cy="10.2" r="1.35" />
      <circle cx="11.7" cy="10.2" r="1.35" />
    </>
  ),
  waiting: <path className={s.line} d="M5 10.4h2.6M10.4 10.4H13" />,
  done: <path className={s.line} d="M5 10.8q1.3-1.8 2.6 0M10.4 10.8q1.3-1.8 2.6 0" />,
  failed: (
    <path className={s.line} d="m5.2 9.1 2.2 2.2m0-2.2-2.2 2.2m5.4-2.2 2.2 2.2m0-2.2-2.2 2.2" />
  ),
};

/**
 * The AI of this app, as a small robot. It is shown where a model works or is about to, and only
 * there. Decorative: the text next to it says that it is AI and what it does.
 */
export function Robot({ as: role, state = "idle", size = "sm", className }: RobotProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      data-robot={role}
      data-state={state}
      className={cx(s.robot, s[size], className)}
    >
      <g className={s.body}>
        <path className={s.line} d="M9 5.5V3.2" />
        <circle className={s.lamp} cx="9" cy="2.4" r="1.4" />
        {/* The head, with the face cut out so that it takes the colour behind the robot. */}
        <path
          fillRule="evenodd"
          d="M5.2 5h7.6A3.7 3.7 0 0 1 16.5 8.7v3.1a3.7 3.7 0 0 1-3.7 3.7H5.2A3.7 3.7 0 0 1 1.5 11.8V8.7A3.7 3.7 0 0 1 5.2 5ZM5.4 6.9A2.2 2.2 0 0 0 3.2 9.1v2.3a2.2 2.2 0 0 0 2.2 2.2h7.2a2.2 2.2 0 0 0 2.2-2.2V9.1a2.2 2.2 0 0 0-2.2-2.2z"
        />
        <g className={s.eyes}>{EYES[state]}</g>
        <path d="M5.4 16.6h7.2a2 2 0 0 1 2 2V22H3.4v-3.4a2 2 0 0 1 2-2z" />
      </g>
      <g className={s.tool}>{TOOL[role]}</g>
      {state === "done" && (
        <g className={s.badge}>
          <circle cx="19.3" cy="4.7" r="4" />
          <path d="m17.5 4.8 1.3 1.3 2.4-2.6" />
        </g>
      )}
    </svg>
  );
}
