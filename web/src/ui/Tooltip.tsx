import * as RT from "@radix-ui/react-tooltip";
import type { ReactElement, ReactNode } from "react";
import s from "./Tooltip.module.css";

/** Mount once near the root of the app. */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return <RT.Provider delayDuration={400}>{children}</RT.Provider>;
}

export type TooltipProps = {
  content: ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  /** The element that gets the tooltip. It must accept a ref and DOM props. */
  children: ReactElement;
};

/** Supplementary hint on hover and focus. Never the only place an instruction appears. */
export function Tooltip({ content, side = "top", children }: TooltipProps) {
  return (
    <RT.Root>
      <RT.Trigger asChild>{children}</RT.Trigger>
      <RT.Portal>
        <RT.Content side={side} sideOffset={6} className={s.content}>
          {content}
        </RT.Content>
      </RT.Portal>
    </RT.Root>
  );
}
