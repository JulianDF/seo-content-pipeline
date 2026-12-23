import { JWT } from "google-auth-library";
import { z } from "zod";
import { SearchConsoleError } from "./errors.js";

export const SEARCH_CONSOLE_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";

const keySchema = z.object({
  type: z.literal("service_account"),
  client_email: z.string().trim().min(3).max(320).includes("@"),
  private_key: z
    .string()
    .min(100)
    .max(10_000)
    .refine((k) => /-----BEGIN (RSA )?PRIVATE KEY-----/.test(k)),
  private_key_id: z.string().max(200).optional(),
});

/** The parts of a service account key file this connector uses. */
export type ServiceAccountKey = {
  client_email: string;
  private_key: string;
  private_key_id?: string;
};

/**
 * Validates the text of a service account JSON key file. Errors never include the content.
 */
export function parseServiceAccountKey(text: string): ServiceAccountKey {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SearchConsoleError(
      "invalid_key",
      "The key is not valid JSON. Paste the whole content of the service account key file.",
    );
  }
  const parsed = keySchema.safeParse(raw);
  if (!parsed.success) {
    throw new SearchConsoleError(
      "invalid_key",
      'This is not a service account key. It needs "type": "service_account", a "client_email" and a "private_key".',
    );
  }
  const k = parsed.data;
  return {
    client_email: k.client_email,
    private_key: k.private_key,
    ...(k.private_key_id ? { private_key_id: k.private_key_id } : {}),
  };
}

/** Gives the connector a bearer token. Implementations cache and refresh it. */
export type TokenProvider = {
  getAccessToken(): Promise<string>;
};

export type JwtTokenOptions = {
  /** Replaces the HTTP call to Google's token endpoint. For tests. */
  fetchImplementation?: typeof fetch;
};

/** Signs a JWT with the service account key and exchanges it for a read-only access token. */
export function createJwtTokenProvider(
  key: ServiceAccountKey,
  opts: JwtTokenOptions = {},
): TokenProvider {
  const jwt = new JWT({
    email: key.client_email,
    key: key.private_key,
    ...(key.private_key_id ? { keyId: key.private_key_id } : {}),
    scopes: [SEARCH_CONSOLE_SCOPE],
    ...(opts.fetchImplementation
      ? { transporterOptions: { fetchImplementation: opts.fetchImplementation } }
      : {}),
  });
  return {
    async getAccessToken() {
      try {
        const r = await jwt.getAccessToken();
        if (!r.token) throw new Error("no token");
        return r.token;
      } catch {
        // The library's message can echo parts of the request, so it is not passed on.
        throw new SearchConsoleError(
          "auth_failed",
          "Google did not accept the service account key. Check that the key is active and was not deleted in Google Cloud.",
        );
      }
    },
  };
}
