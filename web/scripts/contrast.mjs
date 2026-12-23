// Checks WCAG contrast of the token colour pairs in src/styles/tokens.css.
// Run: node web/scripts/contrast.mjs   (exits 1 if any pair fails)
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8");
const tokens = {};
for (const m of css.matchAll(
  /--(color-[a-z0-9-]+):\s*light-dark\((#[0-9a-f]{6}),\s*(#[0-9a-f]{6})\)/g,
)) {
  tokens[m[1]] = { light: m[2], dark: m[3] };
}

function lum(hex) {
  const c = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

const BGS = ["color-paper", "color-surface", "color-sunken"];
const checks = [
  ...["color-ink", "color-ink-muted", "color-ink-faint"].flatMap((fg) =>
    BGS.map((bg) => [fg, bg, 4.5]),
  ),
  ...["info", "success", "warning", "danger"].flatMap((t) => [
    [`color-${t}`, "color-paper", 4.5],
    [`color-${t}`, "color-surface", 4.5],
    [`color-${t}`, `color-${t}-subtle`, 4.5],
    ["color-ink", `color-${t}-subtle`, 4.5],
    [`color-${t}-dot`, "color-paper", 3],
    [`color-${t}-dot`, "color-surface", 3],
  ]),
  ["color-neutral-dot", "color-paper", 3],
  ["color-control-border", "color-paper", 3],
  ["color-control-border", "color-surface", 3],
  ["color-diff-insert-ink", "color-diff-insert", 4.5],
  ["color-diff-delete-ink", "color-diff-delete", 4.5],
  ["color-ink", "color-selection", 4.5],
  ["color-ink", "color-mark", 4.5],
];

let failed = 0;
for (const theme of ["light", "dark"]) {
  for (const [fg, bg, min] of checks) {
    const a = tokens[fg]?.[theme];
    const b = tokens[bg]?.[theme];
    if (!a || !b) {
      console.log(`missing ${fg} or ${bg}`);
      failed++;
      continue;
    }
    const r = ratio(a, b);
    const ok = r >= min;
    if (!ok) failed++;
    console.log(
      `${ok ? "ok  " : "FAIL"} ${theme.padEnd(5)} ${fg} on ${bg}: ${r.toFixed(2)} (min ${min})`,
    );
  }
}
// Accent defaults (computed in CSS; checked here for the default brand colour).
const accent = "#2f5596";
const accentChecks = [
  ["accent fill / white text", accent, "#ffffff", 4.5],
  ["accent text on light paper", accent, tokens["color-paper"].light, 4.5],
  ["accent text on light surface", accent, tokens["color-surface"].light, 4.5],
  ["danger fill / white text", tokens["color-danger-fill"].light, "#ffffff", 4.5],
  ["dark danger fill / white text", tokens["color-danger-fill"].dark, "#ffffff", 4.5],
];
for (const [name, a, b, min] of accentChecks) {
  const r = ratio(a, b);
  if (r < min) failed++;
  console.log(`${r >= min ? "ok  " : "FAIL"} ${name}: ${r.toFixed(2)} (min ${min})`);
}
console.log(failed ? `${failed} failing pair(s)` : "all pairs pass");
process.exit(failed ? 1 : 0);
