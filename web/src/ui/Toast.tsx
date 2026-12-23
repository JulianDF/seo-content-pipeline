import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { t } from "../i18n/t.js";
import { cx } from "./cx.js";
import { IconButton } from "./IconButton.js";
import s from "./Toast.module.css";

export type ToastTone = "neutral" | "success" | "danger";

export type ToastAction = {
  label: string;
  onClick: () => void;
};

export type ToastOptions = {
  title: string;
  description?: string;
  tone?: ToastTone;
  /** One action, for example Undo or Retry. Clicking it also dismisses the toast. */
  action?: ToastAction;
  /** Milliseconds. Default 6000, or 10000 with an action. Errors never time out. */
  duration?: number;
  /** Toasts with the same id replace each other instead of stacking. */
  id?: string;
};

type ToastItem = ToastOptions & { id: string; tone: ToastTone };

type ToastApi = {
  show: (opts: ToastOptions) => string;
  dismiss: (id: string) => void;
};

const ToastContext = createContext<ToastApi | null>(null);
const MAX_VISIBLE = 3;
let counter = 0;

/** Holds the toast queue and the polite live region. Mount once, near the root. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setItems((list) => list.filter((x) => x.id !== id));
  }, []);

  const show = useCallback((opts: ToastOptions) => {
    counter += 1;
    const id = opts.id ?? `toast-${counter}`;
    const item: ToastItem = { ...opts, id, tone: opts.tone ?? "neutral" };
    setItems((list) => [...list.filter((x) => x.id !== id), item]);
    return id;
  }, []);

  const api = useMemo(() => ({ show, dismiss }), [show, dismiss]);
  const visible = items.slice(-MAX_VISIBLE);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <section className={s.region} aria-label={t("toast.region")}>
        <ol className={s.list} aria-live="polite" aria-relevant="additions text">
          {visible.map((item) => (
            <ToastView key={item.id} item={item} onDismiss={() => dismiss(item.id)} />
          ))}
        </ol>
      </section>
    </ToastContext.Provider>
  );
}

const ICONS = { neutral: Info, success: CheckCircle2, danger: AlertCircle } as const;

function ToastView({ item, onDismiss }: { item: ToastItem; onDismiss: () => void }) {
  const [paused, setPaused] = useState(false);
  const remaining = useRef(item.duration ?? (item.action ? 10_000 : 6_000));
  const persistent = item.tone === "danger" && item.duration === undefined;

  useEffect(() => {
    if (persistent || paused) return;
    const started = Date.now();
    const timer = setTimeout(onDismiss, remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current -= Date.now() - started;
    };
  }, [paused, persistent, onDismiss]);

  const Icon = ICONS[item.tone];
  return (
    <li
      className={cx(s.toast, s[item.tone])}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <Icon className={s.icon} aria-hidden="true" />
      <div className={s.text}>
        <p className={s.title}>{item.title}</p>
        {item.description && <p className={s.description}>{item.description}</p>}
      </div>
      {item.action && (
        <button
          type="button"
          className={s.action}
          onClick={() => {
            item.action?.onClick();
            onDismiss();
          }}
        >
          {item.action.label}
        </button>
      )}
      <IconButton
        label={t("common.dismiss")}
        icon={<X />}
        size="sm"
        onClick={onDismiss}
        className={s.dismiss}
      />
    </li>
  );
}

/** Shows transient messages. Use `useApiErrorToast` from api/ for request errors. */
export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside ToastProvider");
  return ctx;
}
