import { z } from "zod";

/*
 * Brand kit (white-label): schemas, limits and the contrast rules. The same functions run on the
 * server (validation) and in the web app (live preview), so the preview never disagrees with
 * what the server accepts.
 */

export const DEFAULT_BRAND_NAME = "SEO Content Pipeline";
export const DEFAULT_ACCENT = "#2f5596";
export const BRAND_NAME_MAX = 40;
export const BRAND_SLOTS = ["light", "dark", "favicon"] as const;
export type BrandSlot = (typeof BRAND_SLOTS)[number];
export const BRAND_UPLOAD_MAX_BYTES = 512 * 1024;
export const BRAND_UPLOAD_MIME = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"];
/** Longest side of a stored logo, and the favicon size, in pixels. */
export const BRAND_LOGO_MAX_PX = 1024;
export const BRAND_FAVICON_PX = 64;

/** Text on the accent colour is white or this near-black, whichever reads better. */
export const NEAR_BLACK = "#0a0a0a";
const WHITE = "#ffffff";
const AA_TEXT = 4.5;

/** Neutral backgrounds of tokens.css (--color-paper, --color-surface, --color-sunken). */
const BACKGROUNDS = {
  light: ["#f7f4ed", "#fdfbf7", "#efebe2"],
  dark: ["#191714", "#211f1b", "#141210"],
} as const;

/** The page background of each theme (--color-paper), for previews and hints. */
export const PAPER = { light: BACKGROUNDS.light[0], dark: BACKGROUNDS.dark[0] } as const;

export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/* ---- Colour maths ---- */

type Rgb = [number, number, number];

function hexToRgb(hex: string): Rgb {
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255) as Rgb;
}
function rgbToHex(rgb: Rgb): string {
  return `#${rgb
    .map((v) =>
      Math.round(Math.min(1, Math.max(0, v)) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}
const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const fromLinear = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

/** WCAG relative luminance of a `#rrggbb` colour. */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map(toLinear) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio (1 to 21) between two `#rrggbb` colours. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
}

type Oklch = { l: number; c: number; h: number };

function toOklch(hex: string): Oklch {
  const [r, g, b] = hexToRgb(hex).map(toLinear) as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { l: L, c: Math.hypot(A, B), h: Math.atan2(B, A) };
}

function oklchToLinear({ l, c, h }: Oklch): Rgb {
  const A = c * Math.cos(h);
  const B = c * Math.sin(h);
  const l_ = (l + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m_ = (l - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s_ = (l - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
}

/** Colour with this lightness and hue, keeping as much chroma as fits in sRGB (up to `c`). */
function oklchToHex(color: Oklch): string {
  const inGamut = (rgb: Rgb) => rgb.every((v) => v >= -0.0005 && v <= 1.0005);
  let rgb = oklchToLinear(color);
  if (!inGamut(rgb)) {
    let lo = 0;
    let hi = color.c;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(oklchToLinear({ ...color, c: mid }))) lo = mid;
      else hi = mid;
    }
    rgb = oklchToLinear({ ...color, c: lo });
  }
  return rgbToHex(rgb.map(fromLinear) as Rgb);
}

/**
 * The colour tokens.css derives from the accent for links, focus rings and the selected icon
 * (`--color-accent-text`): in light mode the lightness is capped at 0.46 and chroma at 0.16, in dark mode raised to
 * at least 0.78 with chroma at most 0.12. Keep in step with tokens.css.
 */
export function derivedAccentText(accent: string, theme: "light" | "dark"): string {
  const o = toOklch(accent);
  return theme === "light"
    ? oklchToHex({ l: Math.min(o.l, 0.46), c: Math.min(o.c, 0.16), h: o.h })
    : oklchToHex({ l: Math.max(o.l, 0.78), c: Math.min(o.c, 0.12), h: o.h });
}

export type AccentCheck = {
  ok: boolean;
  /** Text colour used on the accent fill, and its contrast ratio. */
  onAccent: { color: string; ratio: number };
  /** Lowest contrast of the derived accent text colour over the neutral backgrounds. */
  text: { light: number; dark: number };
  /** Plain sentences that say why the colour is refused. Empty when ok. */
  problems: string[];
};

/**
 * Checks an accent against WCAG AA (4.5:1 for text): the text on the accent fill (white or
 * near-black, the better of the two) and the accent-coloured text (links, focus ring) the app
 * derives for each theme. Mid-tone colours near a luminance of 0.19 fail the first, because
 * neither white nor near-black reaches 4.5:1 on them.
 */
export function checkAccent(accent: string): AccentCheck {
  if (!HEX_COLOR.test(accent)) throw new Error("accent must be #rrggbb");
  const hex = accent.toLowerCase();
  const white = contrastRatio(WHITE, hex);
  const dark = contrastRatio(NEAR_BLACK, hex);
  const onAccent =
    white >= dark ? { color: WHITE, ratio: white } : { color: NEAR_BLACK, ratio: dark };
  const worst = (theme: "light" | "dark") => {
    const text = derivedAccentText(hex, theme);
    return Math.min(...BACKGROUNDS[theme].map((bg) => contrastRatio(text, bg)));
  };
  const text = { light: worst("light"), dark: worst("dark") };
  const problems: string[] = [];
  const fmt = (n: number) => (Math.floor(n * 100) / 100).toFixed(2);
  if (onAccent.ratio < AA_TEXT) {
    problems.push(
      `Text on this colour would reach only ${fmt(onAccent.ratio)}:1 (white ${fmt(white)}:1, near-black ${fmt(dark)}:1). Pick a slightly darker or lighter colour; 4.5:1 is needed.`,
    );
  }
  if (text.light < AA_TEXT) {
    problems.push(
      `Links in this colour would reach only ${fmt(text.light)}:1 on the light theme; 4.5:1 is needed.`,
    );
  }
  if (text.dark < AA_TEXT) {
    problems.push(
      `Links in this colour would reach only ${fmt(text.dark)}:1 on the dark theme; 4.5:1 is needed.`,
    );
  }
  return { ok: problems.length === 0, onAccent, text, problems };
}

/* ---- Schemas ---- */

/** Plain text, 1 to 40 characters, no markup characters and no control characters. */
export const brandNameSchema = z
  .string()
  .trim()
  .min(1, "Enter a product name.")
  .max(BRAND_NAME_MAX, `Use at most ${BRAND_NAME_MAX} characters.`)
  .refine((v) => !/[<>\p{C}]/u.test(v), "Use plain text: no markup or control characters.");

/** Strict `#rrggbb`, stored in lower case, and it must pass the contrast rules. */
export const brandAccentSchema = z
  .string()
  .regex(HEX_COLOR, "Use a colour like #2f5596 (six hex digits).")
  .transform((v) => v.toLowerCase())
  .superRefine((v, ctx) => {
    const check = checkAccent(v);
    for (const message of check.problems) ctx.addIssue({ code: "custom", message });
  });

export const brandInputSchema = z.object({ name: brandNameSchema, accent: brandAccentSchema });
export type BrandInput = z.infer<typeof brandInputSchema>;

const fileName = z.string().regex(/^[a-f0-9]{64}\.png$/);

/** What is stored in the `brand` setting. Files are content-addressed names in the brand folder. */
export const brandStoredSchema = z.object({
  name: brandNameSchema,
  accent: brandAccentSchema,
  logo_light: fileName.nullable(),
  logo_dark: fileName.nullable(),
  favicon: fileName.nullable(),
  updated_at: z.iso.datetime().nullable(),
});
export type BrandStored = z.infer<typeof brandStoredSchema>;

export const DEFAULT_BRAND_STORED: BrandStored = {
  name: DEFAULT_BRAND_NAME,
  accent: DEFAULT_ACCENT,
  logo_light: null,
  logo_dark: null,
  favicon: null,
  updated_at: null,
};

/** The public response of GET /api/brand and the body returned by every write. Nothing else. */
export const brandSchema = z.object({
  name: z.string(),
  accent: z.string(),
  logo_light_url: z.string().nullable(),
  logo_dark_url: z.string().nullable(),
  favicon_url: z.string().nullable(),
  updated_at: z.string().nullable(),
});
export type BrandDto = z.infer<typeof brandSchema>;

export const brandSlotQuerySchema = z.object({ slot: z.enum(BRAND_SLOTS) });
