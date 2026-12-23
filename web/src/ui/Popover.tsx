import * as RP from "@radix-ui/react-popover";
import { type ComponentPropsWithoutRef, type ElementRef, forwardRef, type ReactNode } from "react";
import { cx } from "./cx.js";
import s from "./Popover.module.css";

/** Always non-modal: the modal mode injects a <style> element, which the CSP blocks. */
export function Popover(props: Omit<ComponentPropsWithoutRef<typeof RP.Root>, "modal">) {
  return <RP.Root modal={false} {...props} />;
}

export function PopoverTrigger(
  props: Omit<ComponentPropsWithoutRef<typeof RP.Trigger>, "asChild">,
) {
  return <RP.Trigger asChild {...props} />;
}

export type PopoverContentProps = Omit<ComponentPropsWithoutRef<typeof RP.Content>, "title"> & {
  /** Heading at the top of the popover. */
  title?: ReactNode;
};

export const PopoverContent = forwardRef<ElementRef<typeof RP.Content>, PopoverContentProps>(
  function PopoverContent(
    { title, className, children, align = "start", sideOffset = 6, ...rest },
    ref,
  ) {
    return (
      <RP.Portal>
        <RP.Content
          ref={ref}
          align={align}
          sideOffset={sideOffset}
          className={cx(s.content, className)}
          {...rest}
        >
          {title && <h2 className={s.title}>{title}</h2>}
          {children}
        </RP.Content>
      </RP.Portal>
    );
  },
);
