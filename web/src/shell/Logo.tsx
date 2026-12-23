import type { Brand } from "../brand/brand.js";
import { cx } from "../ui/cx.js";
import s from "./Logo.module.css";

/**
 * The one logo slot. Shows the uploaded logo for the current theme (the light logo is used on
 * both themes when no dark one was uploaded), or a typographic wordmark with the product name.
 * Logos are PNG files shown through <img> only.
 */
export function Logo({ brand, compact = false }: { brand: Brand; compact?: boolean }) {
  if (!brand.ready) return <span className={s.pending} aria-hidden="true" />;
  const light = brand.logoLightUrl ?? brand.logoDarkUrl;
  const dark = brand.logoDarkUrl ?? brand.logoLightUrl;
  if (light && dark) {
    const same = light === dark;
    return (
      <>
        <img
          className={cx(s.image, compact && s.compactImage, !same && s.forLight)}
          src={light}
          alt={brand.name}
        />
        {!same && (
          <img
            className={cx(s.image, compact && s.compactImage, s.forDark)}
            src={dark}
            alt={brand.name}
          />
        )}
      </>
    );
  }
  const initial = brand.name.trim().charAt(0).toUpperCase();
  return (
    <span className={s.wordmark} aria-label={brand.name} role="img">
      <span className={s.mark} aria-hidden="true">
        {initial}
      </span>
      {!compact && (
        <span className={s.name} aria-hidden="true">
          {brand.name}
        </span>
      )}
    </span>
  );
}
