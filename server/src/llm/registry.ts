import type { ModelRole, Provider } from "@scp/shared";
import { PROVIDERS } from "@scp/shared";
import { ROLE_CAPABILITIES } from "./defaults.js";
import { createAnthropicAdapter } from "./providers/anthropic.js";
import { createGoogleAdapter } from "./providers/google.js";
import { createOpenAIAdapter } from "./providers/openai.js";
import type { AdapterMap, ProviderAdapter } from "./types.js";

/** The real adapters. Tests pass their own map instead. */
export function defaultAdapters(): AdapterMap {
  return {
    anthropic: createAnthropicAdapter(),
    openai: createOpenAIAdapter(),
    google: createGoogleAdapter(),
  };
}

export function canServe(adapter: ProviderAdapter, role: ModelRole): boolean {
  return ROLE_CAPABILITIES[role].every((c) => adapter.capabilities[c]);
}

/** Providers whose adapter is built and has the capabilities for the role. */
export function providersForRole(adapters: AdapterMap, role: ModelRole): Provider[] {
  return PROVIDERS.filter((p) => adapters[p].implemented && canServe(adapters[p], role));
}
