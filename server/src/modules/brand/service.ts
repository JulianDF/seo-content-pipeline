import { rm } from "node:fs/promises";
import { join } from "node:path";
import {
  type BrandDto,
  type BrandSlot,
  type BrandStored,
  DEFAULT_BRAND_STORED,
} from "@scp/shared/brand";
import type { Db } from "../../db/client.js";
import { resolveMediaPath, storeMedia } from "../../lib/media.js";
import { getSetting, setSetting } from "../../settings/store.js";

/** Brand files live in their own folder inside MEDIA_DIR, so the public route cannot reach the rest. */
export const BRAND_SUBDIR = "brand";
export const BRAND_FILE_URL = "/api/brand/files/";
export const BRAND_FILE_NAME = /^[a-f0-9]{64}\.png$/;

export const brandDir = (mediaDir: string) => join(mediaDir, BRAND_SUBDIR);

const FIELD = { light: "logo_light", dark: "logo_dark", favicon: "favicon" } as const;

export const getBrand = (db: Db, siteId: string): Promise<BrandStored> =>
  getSetting(db, siteId, "brand");

const url = (file: string | null) => (file ? `${BRAND_FILE_URL}${file}` : null);

/** The public shape. Exactly these fields, nothing else. */
export function toDto(b: BrandStored): BrandDto {
  return {
    name: b.name,
    accent: b.accent,
    logo_light_url: url(b.logo_light),
    logo_dark_url: url(b.logo_dark),
    favicon_url: url(b.favicon),
    updated_at: b.updated_at,
  };
}

async function save(db: Db, siteId: string, next: BrandStored): Promise<BrandStored> {
  const stored = { ...next, updated_at: new Date().toISOString() };
  return (await setSetting(db, siteId, "brand", stored)) as BrandStored;
}

export async function saveTextFields(
  db: Db,
  siteId: string,
  input: { name: string; accent: string },
): Promise<BrandStored> {
  const current = await getBrand(db, siteId);
  return save(db, siteId, { ...current, name: input.name, accent: input.accent });
}

/** Removes a stored file when no slot uses it any more. Never throws. */
async function dropIfUnused(mediaDir: string, brand: BrandStored, file: string | null) {
  if (!file) return;
  if ([brand.logo_light, brand.logo_dark, brand.favicon].includes(file)) return;
  try {
    await rm(resolveMediaPath(brandDir(mediaDir), file), { force: true });
  } catch {
    // A file that cannot be removed is only wasted space.
  }
}

export async function setSlotFile(
  db: Db,
  siteId: string,
  mediaDir: string,
  slot: BrandSlot,
  png: Buffer,
): Promise<{ brand: BrandStored; bytes: number }> {
  const stored = await storeMedia(brandDir(mediaDir), png);
  const current = await getBrand(db, siteId);
  const previous = current[FIELD[slot]];
  const next = await save(db, siteId, { ...current, [FIELD[slot]]: stored.fileName });
  if (previous !== stored.fileName) await dropIfUnused(mediaDir, next, previous);
  return { brand: next, bytes: stored.bytes };
}

export async function clearSlot(
  db: Db,
  siteId: string,
  mediaDir: string,
  slot: BrandSlot,
): Promise<BrandStored> {
  const current = await getBrand(db, siteId);
  const previous = current[FIELD[slot]];
  const next = await save(db, siteId, { ...current, [FIELD[slot]]: null });
  await dropIfUnused(mediaDir, next, previous);
  return next;
}

/** Back to the defaults: name, accent and all three files. */
export async function resetBrand(db: Db, siteId: string, mediaDir: string): Promise<BrandStored> {
  const current = await getBrand(db, siteId);
  const next = await save(db, siteId, { ...DEFAULT_BRAND_STORED });
  for (const f of [current.logo_light, current.logo_dark, current.favicon]) {
    await dropIfUnused(mediaDir, next, f);
  }
  return next;
}
