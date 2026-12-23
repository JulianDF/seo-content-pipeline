import { type BrandDto, brandSchema, DEFAULT_ACCENT, DEFAULT_BRAND_NAME } from "@scp/shared/brand";

/**
 * White-label brand: a product name, an accent colour, a logo for light and one for dark
 * backgrounds, and a favicon. Nothing else is themable. Everything derived from the accent
 * (hover, subtle, focus, text on accent) is computed in tokens.css from the one custom property.
 *
 * The accent is set with `style.setProperty` on the root element. That is a CSSOM write, which the
 * Content-Security-Policy (`style-src 'self'`) allows; a style attribute in markup would not be.
 */
export type Brand = {
  /** False until the first answer from the server (or the cache) arrived. The logo waits for it. */
  ready: boolean;
  name: string;
  accent: string;
  logoLightUrl: string | null;
  logoDarkUrl: string | null;
  faviconUrl: string | null;
  updatedAt: string | null;
};

export const DEFAULT_BRAND: Brand = {
  ready: true,
  name: DEFAULT_BRAND_NAME,
  accent: DEFAULT_ACCENT,
  logoLightUrl: null,
  logoDarkUrl: null,
  faviconUrl: null,
  updatedAt: null,
};

export function brandFromDto(dto: BrandDto): Brand {
  return {
    ready: true,
    name: dto.name,
    accent: dto.accent,
    logoLightUrl: dto.logo_light_url,
    logoDarkUrl: dto.logo_dark_url,
    faviconUrl: dto.favicon_url,
    updatedAt: dto.updated_at,
  };
}

const CACHE_KEY = "scp.brand";
const DEFAULT_FAVICON = { href: "/favicon.svg", type: "image/svg+xml" };

/** The brand saved by the last visit, or null. Parsed with the same schema as the API. */
export function readCachedBrand(): BrandDto | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = brandSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writeCachedBrand(dto: BrandDto): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(dto));
  } catch {
    // Storage unavailable: the next visit shows the default until the server answers.
  }
}

function setFavicon(url: string | null): void {
  let link = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.appendChild(link);
  }
  const next = url ? { href: url, type: "image/png" } : DEFAULT_FAVICON;
  if (link.getAttribute("href") !== next.href) link.setAttribute("href", next.href);
  link.type = next.type;
}

/** Applies accent and favicon to the document. Safe to call repeatedly. */
export function applyBrand(brand: Brand, root: HTMLElement = document.documentElement): void {
  if (CSS.supports("color", brand.accent)) root.style.setProperty("--brand-accent", brand.accent);
  else root.style.removeProperty("--brand-accent");
  setFavicon(brand.faviconUrl);
}

/** Called once before the first render: applies the cached brand so later visits do not flash. */
export function applyCachedBrand(): void {
  const cached = readCachedBrand();
  if (cached) applyBrand(brandFromDto(cached));
}
