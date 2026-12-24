import { useMutation } from "@tanstack/react-query";
import { ApiError, api } from "../../api/client.js";

export type RetryRequest = { id: string; replaceEdits: boolean };

/** Runs the writer again on a failed article. The server asks first when a person edited it. */
export function useRetryArticle() {
  return useMutation({
    mutationFn: ({ id, replaceEdits }: RetryRequest) =>
      api.send(
        "POST",
        `/api/articles/${id}/retry`,
        replaceEdits ? { replace_edits: true } : undefined,
      ),
  });
}

/** The article has a person's edits, so writing again needs their yes. */
export function hasEdits(err: unknown): boolean {
  return err instanceof ApiError && err.code === "has_edits";
}
