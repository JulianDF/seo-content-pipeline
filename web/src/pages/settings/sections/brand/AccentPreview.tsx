import { checkAccent, contrastRatio, HEX_COLOR, PAPER } from "@scp/shared/brand";
import { Palette } from "lucide-react";
import { useEffect, useRef } from "react";
import { t } from "../../../../i18n/t.js";
import { Banner } from "../../../../ui/Banner.js";
import { Button } from "../../../../ui/Button.js";
import s from "./brand.module.css";

/** One themed panel. Its own accent scope gives it its own derived colours (see tokens.css). */
function Panel({ theme, accent }: { theme: "light" | "dark"; accent: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // CSSOM write: allowed by the CSP, unlike a style attribute in markup.
    ref.current?.style.setProperty("--brand-accent", accent);
  }, [accent]);
  return (
    <div ref={ref} className={s.panel} data-theme={theme} data-accent-scope>
      <h4 className={s.panelTitle}>
        {theme === "light" ? t("settings.brand.preview.light") : t("settings.brand.preview.dark")}
      </h4>
      <Button variant="primary" tabIndex={-1}>
        {t("settings.brand.preview.button")}
      </Button>
      <p className={s.sample}>
        <span className={s.sampleLink}>{t("settings.brand.preview.link")}</span>
      </p>
      <div className={s.focusRing}>{t("settings.brand.preview.focus")}</div>
      <div className={s.selected}>
        <Palette className={s.selectedIcon} aria-hidden="true" />
        {t("settings.brand.preview.selected")}
      </div>
    </div>
  );
}

/** Light and dark panels side by side, and the contrast result in words. */
export function AccentPreview({ accent }: { accent: string }) {
  const valid = HEX_COLOR.test(accent);
  const check = valid ? checkAccent(accent) : null;
  const faint = valid
    ? (["light", "dark"] as const)
        .map((theme) => ({ theme, ratio: contrastRatio(accent, PAPER[theme]) }))
        .filter((x) => x.ratio < 1.5)
    : [];
  return (
    <div className={s.previewWrap}>
      <div className={s.panels}>
        <Panel theme="light" accent={valid ? accent : "#2f5596"} />
        <Panel theme="dark" accent={valid ? accent : "#2f5596"} />
      </div>
      {check &&
        (check.ok ? (
          <p className={s.contrastText} role="status">
            <strong>{t("settings.brand.contrast.title")}. </strong>
            {t("settings.brand.contrast.ok", {
              color:
                check.onAccent.color === "#ffffff"
                  ? t("settings.brand.contrast.white")
                  : t("settings.brand.contrast.black"),
              onAccent: check.onAccent.ratio.toFixed(1),
              light: (Math.floor(check.text.light * 10) / 10).toFixed(1),
              dark: (Math.floor(check.text.dark * 10) / 10).toFixed(1),
            })}
          </p>
        ) : (
          <Banner tone="danger" title={t("settings.brand.contrast.fail")} urgent>
            {check.problems.join(" ")}
          </Banner>
        ))}
      {check?.ok &&
        faint.map((f) => (
          <p key={f.theme} className={s.contrastText}>
            {t("settings.brand.contrast.faint", {
              theme: t(`settings.brand.theme.${f.theme}`),
              ratio: f.ratio.toFixed(1),
            })}
          </p>
        ))}
    </div>
  );
}
