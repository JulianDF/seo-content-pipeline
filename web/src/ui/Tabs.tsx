import * as RadixTabs from "@radix-ui/react-tabs";
import { type ComponentPropsWithoutRef, type ElementRef, forwardRef, type ReactNode } from "react";
import { cx } from "./cx.js";
import s from "./Tabs.module.css";

export type TabsProps = ComponentPropsWithoutRef<typeof RadixTabs.Root> & {
  /** "underline" (default) is a row of text tabs. "segmented" is a small boxed switch. */
  variant?: "underline" | "segmented";
};

export const Tabs = forwardRef<ElementRef<typeof RadixTabs.Root>, TabsProps>(function Tabs(
  { variant = "underline", className, ...rest },
  ref,
) {
  return (
    <RadixTabs.Root ref={ref} data-variant={variant} className={cx(s.root, className)} {...rest} />
  );
});

export const TabList = forwardRef<
  ElementRef<typeof RadixTabs.List>,
  ComponentPropsWithoutRef<typeof RadixTabs.List>
>(function TabList({ className, ...rest }, ref) {
  return <RadixTabs.List ref={ref} className={cx(s.list, className)} {...rest} />;
});

export type TabProps = ComponentPropsWithoutRef<typeof RadixTabs.Trigger> & {
  /** Number after the label, such as how many items the tab holds. */
  count?: number | ReactNode;
};

export const Tab = forwardRef<ElementRef<typeof RadixTabs.Trigger>, TabProps>(function Tab(
  { count, className, children, ...rest },
  ref,
) {
  return (
    <RadixTabs.Trigger ref={ref} className={cx(s.tab, className)} {...rest}>
      <span>{children}</span>
      {count !== undefined && <span className={cx(s.count, "num")}>{count}</span>}
    </RadixTabs.Trigger>
  );
});

export const TabPanel = forwardRef<
  ElementRef<typeof RadixTabs.Content>,
  ComponentPropsWithoutRef<typeof RadixTabs.Content>
>(function TabPanel({ className, ...rest }, ref) {
  return <RadixTabs.Content ref={ref} className={cx(s.panel, className)} {...rest} />;
});
