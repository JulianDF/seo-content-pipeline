import * as DM from "@radix-ui/react-dropdown-menu";
import { Check } from "lucide-react";
import { type ComponentPropsWithoutRef, type ElementRef, forwardRef, type ReactNode } from "react";
import { cx } from "./cx.js";
import s from "./Menu.module.css";

/** Always non-modal: the modal mode injects a <style> element, which the CSP blocks. */
export function Menu(props: Omit<ComponentPropsWithoutRef<typeof DM.Root>, "modal">) {
  return <DM.Root modal={false} {...props} />;
}

/** Wraps the element that opens the menu (a Button or IconButton). */
export function MenuTrigger(props: Omit<ComponentPropsWithoutRef<typeof DM.Trigger>, "asChild">) {
  return <DM.Trigger asChild {...props} />;
}

export type MenuContentProps = ComponentPropsWithoutRef<typeof DM.Content>;

export const MenuContent = forwardRef<ElementRef<typeof DM.Content>, MenuContentProps>(
  function MenuContent({ className, align = "start", sideOffset = 4, ...rest }, ref) {
    return (
      <DM.Portal>
        <DM.Content
          ref={ref}
          align={align}
          sideOffset={sideOffset}
          className={cx(s.content, className)}
          {...rest}
        />
      </DM.Portal>
    );
  },
);

export type MenuItemProps = Omit<ComponentPropsWithoutRef<typeof DM.Item>, "children"> & {
  children: ReactNode;
  icon?: ReactNode;
  danger?: boolean;
  /** Keyboard hint shown at the end, such as "Ctrl+E". Display only. */
  shortcut?: string;
};

export const MenuItem = forwardRef<ElementRef<typeof DM.Item>, MenuItemProps>(function MenuItem(
  { icon, danger, shortcut, className, children, ...rest },
  ref,
) {
  return (
    <DM.Item ref={ref} className={cx(s.item, danger && s.danger, className)} {...rest}>
      <span className={s.icon}>{icon}</span>
      <span className={s.text}>{children}</span>
      {shortcut && <span className={s.shortcut}>{shortcut}</span>}
    </DM.Item>
  );
});

export function MenuSeparator({
  className,
  ...rest
}: ComponentPropsWithoutRef<typeof DM.Separator>) {
  return <DM.Separator className={cx(s.separator, className)} {...rest} />;
}

export function MenuLabel({ className, ...rest }: ComponentPropsWithoutRef<typeof DM.Label>) {
  return <DM.Label className={cx(s.label, className)} {...rest} />;
}

export const MenuRadioGroup = DM.RadioGroup;

export const MenuRadioItem = forwardRef<
  ElementRef<typeof DM.RadioItem>,
  ComponentPropsWithoutRef<typeof DM.RadioItem>
>(function MenuRadioItem({ className, children, ...rest }, ref) {
  return (
    <DM.RadioItem ref={ref} className={cx(s.item, className)} {...rest}>
      <span className={s.icon}>
        <DM.ItemIndicator>
          <Check />
        </DM.ItemIndicator>
      </span>
      <span className={s.text}>{children}</span>
    </DM.RadioItem>
  );
});
