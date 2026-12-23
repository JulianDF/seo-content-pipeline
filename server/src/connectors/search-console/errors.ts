export type SearchConsoleErrorCode =
  | "invalid_key"
  | "auth_failed"
  | "api_not_enabled"
  | "property_not_visible"
  | "property_unverified"
  | "permission_denied"
  | "rate_limited"
  | "unavailable"
  | "timeout"
  | "network"
  | "bad_response"
  | "too_many_rows";

/**
 * A failure talking to Search Console. `message` is written for the person who configures the
 * connection and never contains the key, a token or a response body.
 */
export class SearchConsoleError extends Error {
  constructor(
    readonly code: SearchConsoleErrorCode,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "SearchConsoleError";
  }
}
