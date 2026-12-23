import { X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { t } from "../i18n/t.js";
import { cx } from "./cx.js";
import s from "./Dialog.module.css";
import { IconButton } from "./IconButton.js";

const FIELD_SELECTOR =
  'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not(:disabled):not([readonly]), textarea:not(:disabled):not([readonly]), select:not(:disabled)';

export type DialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  /** One or two sentences under the title. Becomes the accessible description. */
  description?: ReactNode;
  /** Buttons in the footer, primary last (it ends up at the inline end). */
  footer?: ReactNode;
  size?: "sm" | "md" | "lg";
  /** Close when the backdrop is clicked. Off for forms with unsaved input. */
  dismissOnBackdrop?: boolean;
  /** Element to focus when the dialog opens. Wins over `autoFocusField`. */
  initialFocus?: React.RefObject<HTMLElement | null>;
  /**
   * Focus the first editable field (input, textarea or select) when the dialog opens, so a form
   * can be typed into at once. Default true. Pass false to keep the browser's choice (the first
   * focusable element, usually the close button), for example in a dialog that only reads.
   */
  autoFocusField?: boolean;
  /** Keep Esc and the close button from closing (for example while a request runs). */
  busy?: boolean;
  className?: string;
  children?: ReactNode;
};

/**
 * Modal dialog on the native <dialog> element: the browser makes the rest of the page inert,
 * traps focus, closes on Esc and returns focus to the trigger. No inline styles are injected.
 */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  footer,
  size = "md",
  dismissOnBackdrop = true,
  initialFocus,
  autoFocusField = true,
  busy = false,
  className,
  children,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();
  const returnTo = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      returnTo.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      el.showModal();
      if (initialFocus?.current) initialFocus.current.focus();
      else if (autoFocusField) {
        el.querySelector<HTMLElement>(FIELD_SELECTOR)?.focus();
      }
    } else if (!open && el.open) {
      el.close();
      // The native return of focus is lost when the trigger re-renders; do it explicitly.
      const back = returnTo.current;
      returnTo.current = null;
      if (back?.isConnected && back !== document.body) back.focus();
    }
  }, [open, initialFocus, autoFocusField]);

  // Close the native dialog if the component unmounts while open.
  useEffect(() => {
    // React detaches the ref before this cleanup runs, so keep the element itself.
    const el = ref.current;
    return () => {
      if (el?.open) {
        el.close();
        const back = returnTo.current;
        if (back?.isConnected && back !== document.body) back.focus();
      }
    };
  }, []);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: backdrop click; Esc is handled by the native cancel event
    <dialog
      ref={ref}
      className={cx(s.dialog, s[size], className)}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onOpenChange(false);
      }}
      onClick={(e) => {
        if (dismissOnBackdrop && !busy && e.target === e.currentTarget) onOpenChange(false);
      }}
    >
      {open && (
        <div className={s.frame}>
          <header className={s.header}>
            <h2 id={titleId} className={s.title}>
              {title}
            </h2>
            <IconButton
              label={t("common.close")}
              icon={<X />}
              size="sm"
              disabled={busy}
              onClick={() => onOpenChange(false)}
              className={s.close}
            />
          </header>
          {description && (
            <p id={descId} className={s.description}>
              {description}
            </p>
          )}
          {children && <div className={s.body}>{children}</div>}
          {footer && <footer className={s.footer}>{footer}</footer>}
        </div>
      )}
    </dialog>
  );
}
