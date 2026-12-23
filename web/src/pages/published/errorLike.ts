import { ApiError } from "../../api/client.js";

/** The HTTP status of an API error, or 0 for anything else. */
export function ApiErrorLike(err: unknown): number {
  return err instanceof ApiError ? err.status : 0;
}
