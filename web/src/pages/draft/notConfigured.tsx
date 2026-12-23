import { useCallback, useState } from "react";
import { ApiError } from "../../api/client.js";
import { t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Link } from "../../ui/Link.js";

/**
 * True for the 409 answers that mean a model role has no usable model or key: `writing_not_configured`,
 * `vision_not_configured` and the like, and `generation_unavailable` from image generation.
 */
export function isNotConfigured(err: unknown): err is ApiError {
  return (
    err instanceof ApiError &&
    err.status === 409 &&
    (err.code.endsWith("_not_configured") || err.code === "generation_unavailable")
  );
}

/**
 * Holds the message of the last "model not set up" answer, so the tab can show it as a banner
 * instead of a toast: `if (!capture(err)) showError(err)`.
 */
export function useNotConfigured() {
  const [problem, setProblem] = useState<string | null>(null);
  const capture = useCallback((err: unknown): boolean => {
    if (!isNotConfigured(err)) return false;
    setProblem(err.serverMessage ?? t("draft.models.body"));
    return true;
  }, []);
  const clear = useCallback(() => setProblem(null), []);
  return { problem, capture, clear };
}

/** The banner for a model that is not set up, with the way to Settings. */
export function NotConfiguredBanner({
  problem,
  onDismiss,
}: {
  problem: string | null;
  onDismiss: () => void;
}) {
  if (!problem) return null;
  return (
    <Banner
      tone="warning"
      title={t("draft.models.title")}
      onDismiss={onDismiss}
      action={<Link to="/settings/models">{t("draft.models.open")}</Link>}
    >
      {problem}
    </Banner>
  );
}
