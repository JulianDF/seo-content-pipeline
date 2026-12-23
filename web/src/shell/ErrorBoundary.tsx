import { Component, type ErrorInfo, type ReactNode } from "react";
import { t } from "../i18n/t.js";
import { Button } from "../ui/Button.js";
import s from "./ErrorBoundary.module.css";

type Props = { children: ReactNode; resetKey?: string };
type State = { error: Error | null };

/** Catches render errors in a page so the shell and navigation keep working. */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Page error", error, info.componentStack);
  }

  override componentDidUpdate(prev: Props): void {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  override render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return <ErrorView error={this.state.error} />;
  }
}

export function ErrorView({ error }: { error: unknown }) {
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return (
    <div className={s.wrap} role="alert">
      <h1 className={s.title}>{t("error.title")}</h1>
      <p className={s.body}>{t("error.body")}</p>
      <div>
        <Button variant="primary" onClick={() => window.location.reload()}>
          {t("error.reload")}
        </Button>
      </div>
      <details className={s.details}>
        <summary>{t("error.details")}</summary>
        <pre>{detail}</pre>
      </details>
    </div>
  );
}
