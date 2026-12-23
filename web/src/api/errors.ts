import { useCallback } from "react";
import type { z } from "zod";
import { hasMessage, t } from "../i18n/t.js";
import { useToast } from "../ui/Toast.js";
import { ApiError } from "./client.js";

/** The first field problem the server named, as "field: message" (or just the message). */
export function firstIssueText(err: unknown): string | undefined {
  if (!(err instanceof ApiError)) return undefined;
  const first = err.issues[0];
  if (!first) return undefined;
  return first.path ? `${first.path}: ${first.message}` : first.message;
}

/** The server's message for one field of a form, or undefined. `paths` are tried in order; a path also matches its children (`cta` matches `cta.url`). */
export function issueFor(err: unknown, ...paths: string[]): string | undefined {
  if (!(err instanceof ApiError)) return undefined;
  for (const path of paths) {
    const hit = err.issues.find((i) => i.path === path || i.path.startsWith(`${path}.`));
    if (hit) return hit.message;
  }
  return undefined;
}

/** A readable sentence for any error thrown by `api` (or anything else). */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "invalid_request") {
      const issue = firstIssueText(err);
      if (issue) return `${t("apiError.invalid_request")} (${issue})`;
    }
    const key = `apiError.${err.code}`;
    if (hasMessage(key)) return t(key);
    if (err.serverMessage) return err.serverMessage;
    if (err.status === 401) return t("apiError.unauthenticated");
    if (err.status === 403) return t("apiError.forbidden");
    if (err.status === 404) return t("apiError.not_found");
    if (err.status === 409) return t("apiError.conflict");
    if (err.status >= 500) return t("apiError.server_error");
    return t("apiError.generic", { code: err.code });
  }
  return t("apiError.generic", { code: err instanceof Error ? err.name : "unknown" });
}

/**
 * One field of the server's error body, parsed with a schema. Undefined when the error is not an
 * `ApiError`, the field is missing or it does not match.
 *
 *   errorField(err, "rule_keys", z.array(z.string()))
 */
export function errorField<T>(err: unknown, key: string, schema: z.ZodType<T>): T | undefined {
  if (!(err instanceof ApiError)) return undefined;
  const parsed = schema.safeParse(err.body[key]);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Convention for request errors: show a persistent error toast with what failed and,
 * when possible, a Retry action. 401 is handled by the auth redirect and is not toasted.
 *
 *   const showError = useApiErrorToast();
 *   useMutation({ mutationFn, onError: (err) => showError(err, { title: "Could not save the idea", retry: () => m.mutate(vars) }) })
 */
export function useApiErrorToast() {
  const toast = useToast();
  return useCallback(
    (err: unknown, opts: { title?: string; retry?: () => void; id?: string } = {}) => {
      if (err instanceof ApiError && err.status === 401) return;
      if (err instanceof DOMException && err.name === "AbortError") return;
      toast.show({
        tone: "danger",
        title: opts.title ?? errorMessage(err),
        ...(opts.title ? { description: errorMessage(err) } : {}),
        ...(opts.retry ? { action: { label: t("common.retry"), onClick: opts.retry } } : {}),
        ...(opts.id ? { id: opts.id } : {}),
      });
    },
    [toast],
  );
}
