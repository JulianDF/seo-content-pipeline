/** Token names shown in the styleguide. Keep in sync with styles/tokens.css. */
export const COLOR_GROUPS: Array<{ name: string; tokens: string[] }> = [
  {
    name: "Neutrals",
    tokens: [
      "paper",
      "surface",
      "sunken",
      "ink",
      "ink-muted",
      "ink-faint",
      "rule",
      "rule-strong",
      "control-border",
    ],
  },
  {
    name: "Accent (derived from --brand-accent)",
    tokens: [
      "accent",
      "accent-hover",
      "accent-active",
      "accent-subtle",
      "accent-subtle-strong",
      "accent-text",
      "accent-on",
    ],
  },
  {
    name: "Status",
    tokens: [
      "info",
      "info-dot",
      "info-subtle",
      "success",
      "success-dot",
      "success-subtle",
      "warning",
      "warning-dot",
      "warning-subtle",
      "danger",
      "danger-dot",
      "danger-subtle",
    ],
  },
  { name: "Marks", tokens: ["selection", "mark", "diff-insert", "diff-delete"] },
];

export const TYPE_STEPS = ["4xl", "3xl", "2xl", "xl", "lg", "md", "sm", "xs"] as const;
export const SPACE_STEPS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;
export const RADII = ["sm", "md", "lg", "full"] as const;
