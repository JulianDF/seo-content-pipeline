import type { BrandDto, BrandSlot } from "@scp/shared/brand";
import { BRAND_UPLOAD_MAX_BYTES, BRAND_UPLOAD_MIME, brandSchema } from "@scp/shared/brand";
import { useState } from "react";
import { api } from "../../../../api/client.js";
import { t } from "../../../../i18n/t.js";
import { Button } from "../../../../ui/Button.js";
import { FileDrop, type FileDropResult } from "../../../../ui/FileDrop.js";
import { useToast } from "../../../../ui/Toast.js";
import { describeError } from "../../common.js";
import s from "./brand.module.css";
import { useBrandCommit } from "./useBrandCommit.js";

const COPY = {
  light: {
    title: "settings.brand.slot.light",
    help: "settings.brand.slot.light.help",
    url: "logo_light_url",
  },
  dark: {
    title: "settings.brand.slot.dark",
    help: "settings.brand.slot.dark.help",
    url: "logo_dark_url",
  },
  favicon: {
    title: "settings.brand.slot.favicon",
    help: "settings.brand.slot.favicon.help",
    url: "favicon_url",
  },
} as const;

/** One uploadable image: current file on a light and a dark background, drop zone, remove. */
export function LogoSlot({
  slot,
  brand,
  name,
}: {
  slot: BrandSlot;
  brand: BrandDto;
  name: string;
}) {
  const copy = COPY[slot];
  const url = brand[copy.url];
  const commit = useBrandCommit();
  const toast = useToast();
  const [results, setResults] = useState<FileDropResult[]>([]);
  const [removing, setRemoving] = useState(false);
  const busy = results.some((r) => r.status === "uploading") || removing;
  const headingId = `brand-slot-${slot}`;

  async function upload(files: File[]) {
    const file = files[0];
    if (!file) return;
    setResults([{ name: file.name, size: file.size, status: "uploading" }]);
    try {
      await api.upload("/api/brand/logo", file, brandSchema, { query: { slot } });
      await commit();
      setResults([{ name: file.name, size: file.size, status: "done" }]);
    } catch (err) {
      setResults([
        { name: file.name, size: file.size, status: "error", message: describeError(err) },
      ]);
    }
  }

  async function remove() {
    setRemoving(true);
    try {
      await api.send("DELETE", "/api/brand/logo", undefined, { query: { slot } });
      await commit();
      setResults([]);
      toast.show({ tone: "success", title: t("settings.brand.slot.removed") });
    } catch (err) {
      toast.show({
        tone: "danger",
        title: t("settings.brand.slot.removeFailed"),
        description: describeError(err),
      });
    } finally {
      setRemoving(false);
    }
  }

  const tile = (theme: "light" | "dark", label: string) => (
    <div className={s.tile} data-theme={theme}>
      <span className={s.tileLabel}>{label}</span>
      {url ? (
        <img
          className={slot === "favicon" ? s.faviconImage : s.logoImage}
          src={url}
          alt={`${name}, ${label.toLowerCase()}`}
        />
      ) : (
        <span className={s.tileEmpty}>{t("settings.brand.slot.none")}</span>
      )}
    </div>
  );

  return (
    <section className={s.slot} aria-labelledby={headingId}>
      <div className={s.slotHead}>
        <div>
          <h4 className={s.slotTitle} id={headingId}>
            {t(copy.title)}
          </h4>
          <p className={s.slotHelp}>{t(copy.help)}</p>
        </div>
        {url && (
          <Button size="sm" variant="quiet" onClick={() => void remove()} loading={removing}>
            {t("settings.brand.slot.remove")}
          </Button>
        )}
      </div>
      <div className={s.tiles}>
        {tile("light", t("settings.brand.slot.onLight"))}
        {tile("dark", t("settings.brand.slot.onDark"))}
      </div>
      <FileDrop
        accept={{ mime: BRAND_UPLOAD_MIME, label: "PNG, JPEG, WebP or SVG" }}
        maxBytes={BRAND_UPLOAD_MAX_BYTES}
        onFiles={(f) => void upload(f)}
        results={results}
        disabled={busy}
      />
    </section>
  );
}
