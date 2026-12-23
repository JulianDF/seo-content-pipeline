import { X } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { t } from "../i18n/t.js";
import { Button, type ButtonProps } from "./Button.js";
import { cx } from "./cx.js";
import s from "./Dialog.module.css";
import { IconButton } from "./IconButton.js";

const FIELD_SELECTOR =
  'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not(:disabled):not([readonly]), textarea:not(:disabled):not([readonly]), select:not(:disabled)';

const CloseContext = createContext<{ close: () => void; busy: boolean } | null>(null);

/**
 * A Cancel button that closes the dialog the same way Escape and the close button do, so a
 * `dirty` dialog asks first. Use it inside a Dialog's `footer` or children.
 */
export function DialogCancel({
  disabled,
  ...rest
}: Omit<ButtonProps, "onClick"> & { ref?: React.Ref<HTMLButtonElement> }) {
  const dialog = useContext(CloseContext);
  if (!dialog) throw new Error("DialogCancel must be inside a Dialog");
  return <Button {...rest} disabled={disabled || dialog.busy} onClick={dialog.close} />;
}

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
  /**
   * There is typed text that closing would lose. Escape, the close button, the backdrop and
   * `DialogCancel` then ask first. `onOpenChange(false)` called by the owner never asks.
   */
  dirty?: boolean;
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
  dirty,
  className,
  children,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();
  const returnTo = useRef<HTMLElement | null>(null);
  const [asking, setAsking] = useState(false);
  const askTitleId = useId();
  const askDescId = useId();
  const keepRef = useRef<HTMLButtonElement>(null);
  /** Where focus was when the confirmation appeared. */
  const editingAt = useRef<HTMLElement | null>(null);
  const wasAsking = useRef(false);

  /** A request to close that came from the person. */
  function requestClose() {
    if (busy) return;
    if (dirty) {
      if (asking) return;
      editingAt.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setAsking(true);
    } else onOpenChange(false);
  }

  useEffect(() => {
    if (!open) {
      wasAsking.current = false;
      setAsking(false);
      return;
    }
    if (asking) keepRef.current?.focus();
    else if (wasAsking.current) {
      const back = editingAt.current;
      if (back?.isConnected && ref.current?.contains(back)) back.focus();
      else ref.current?.querySelector<HTMLElement>(FIELD_SELECTOR)?.focus();
    }
    wasAsking.current = asking;
  }, [open, asking]);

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
    <dialog
      ref={ref}
      className={cx(s.dialog, s[size], className)}
      aria-labelledby={asking ? askTitleId : titleId}
      aria-describedby={asking ? askDescId : description ? descId : undefined}
      onCancel={(e) => {
        e.preventDefault();
        if (asking) setAsking(false);
        else requestClose();
      }}
      onKeyDown={(e) => {
        // With unsaved text, Escape is taken here: a browser may close a dialog on a repeated
        // Escape without letting `cancel` be prevented. Other dialogs keep the native route.
        if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing) return;
        if (!(dirty || asking)) return;
        if (e.target instanceof Element && e.target.closest("dialog") !== ref.current) return;
        e.preventDefault();
        if (asking) setAsking(false);
        else requestClose();
      }}
      onClick={(e) => {
        if (dismissOnBackdrop && e.target === e.currentTarget) requestClose();
      }}
    >
      {open && (
        <CloseContext.Provider value={{ close: requestClose, busy }}>
          {/* Hidden, not removed, while asking: what was typed must survive "Keep editing". */}
          <div className={s.frame} hidden={asking}>
            <header className={s.header}>
              <h2 id={titleId} className={s.title}>
                {title}
              </h2>
              <IconButton
                label={t("common.close")}
                icon={<X />}
                size="sm"
                disabled={busy}
                onClick={requestClose}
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
          {asking && (
            <div className={s.frame}>
              <h2 id={askTitleId} className={s.title}>
                {t("common.discard.title")}
              </h2>
              <p id={askDescId} className={s.description}>
                {t("common.discard.body")}
              </p>
              <footer className={s.footer}>
                <Button ref={keepRef} onClick={() => setAsking(false)}>
                  {t("common.discard.keep")}
                </Button>
                <Button variant="danger" onClick={() => onOpenChange(false)}>
                  {t("common.discard.confirm")}
                </Button>
              </footer>
            </div>
          )}
        </CloseContext.Provider>
      )}
    </dialog>
  );
}
