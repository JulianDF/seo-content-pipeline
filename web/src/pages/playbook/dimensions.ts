import { type MessageKey, t } from "../../i18n/t.js";

const LABELS = {
  length_band: "playbook.dim.length_band",
  intent: "playbook.dim.intent",
  playbook_version: "playbook.dim.playbook_version",
  cluster: "playbook.dim.cluster",
  revised: "playbook.dim.revised",
} as const satisfies Record<string, MessageKey>;

/** A readable label for an internal grouping key; unknown keys are returned unchanged. */
export function dimensionLabel(key: string): string {
  return key in LABELS ? t(LABELS[key as keyof typeof LABELS]) : key;
}

const KEY_PATTERN = new RegExp(`\\b(${Object.keys(LABELS).join("|")})\\b`, "g");

/** Replaces internal grouping keys inside a server-written sentence with readable labels. */
export function humaniseDimensions(text: string | undefined): string | undefined {
  return text?.replace(KEY_PATTERN, (k) => dimensionLabel(k).toLowerCase());
}
