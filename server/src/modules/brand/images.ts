import { BRAND_FAVICON_PX, BRAND_LOGO_MAX_PX, type BrandSlot } from "@scp/shared/brand";
import sharp, { type Sharp } from "sharp";
import { IsolatedLimitError, runIsolated } from "../../lib/isolated.js";
import { detectMediaType } from "../../lib/media.js";
import { SvgError, sanitizeSvg, sizeSvg } from "./svg.js";

/** Pixel limit for decoding an uploaded raster image (about 25 megapixels). */
const MAX_INPUT_PIXELS = 25_000_000;
/** A normal logo renders in well under a second. */
const SVG_TIMEOUT_MS = 10_000;
/** Supported inputs. GIF and AVIF are refused. */
const ACCEPTED = new Set(["png", "jpeg", "webp", "svg"]);

export class BrandImageError extends Error {
  constructor(
    readonly code: "unsupported_type" | "invalid_image",
    message: string,
  ) {
    super(message);
    this.name = "BrandImageError";
  }
}

/** Shrinks to the size of the slot and encodes as PNG. */
function toPng(image: Sharp, slot: BrandSlot): Promise<Buffer> {
  const resized =
    slot === "favicon"
      ? image.resize(BRAND_FAVICON_PX, BRAND_FAVICON_PX, {
          fit: "contain",
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        })
      : image.resize(BRAND_LOGO_MAX_PX, BRAND_LOGO_MAX_PX, {
          fit: "inside",
          withoutEnlargement: true,
        });
  return resized.png({ compressionLevel: 9 }).toBuffer();
}

type SvgResult = { png: Buffer } | { refused: string };

/** Sanitises and draws an SVG. `processBrandImage` runs it in its own process. */
export async function renderSvg(bytes: Buffer, slot: BrandSlot): Promise<SvgResult> {
  try {
    const clean = sanitizeSvg(bytes);
    const svg = sizeSvg(clean, slot === "favicon" ? 256 : BRAND_LOGO_MAX_PX);
    const image = sharp(Buffer.from(svg), { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" });
    return { png: await toPng(image, slot) };
  } catch (err) {
    return { refused: err instanceof SvgError ? err.message : "The image could not be read." };
  }
}

async function isolatedSvg(bytes: Buffer, slot: BrandSlot): Promise<Buffer> {
  let result: SvgResult;
  try {
    result = await runIsolated<SvgResult>(import.meta.url, "renderSvg", [bytes, slot], {
      timeoutMs: SVG_TIMEOUT_MS,
    });
  } catch (err) {
    if (err instanceof IsolatedLimitError) {
      throw new BrandImageError("invalid_image", "The SVG is too complex to draw. Simplify it.");
    }
    throw err;
  }
  if ("refused" in result) throw new BrandImageError("invalid_image", result.refused);
  return result.png;
}

/**
 * Turns an uploaded file into the PNG that is stored. The type comes from the bytes, never from
 * the file name or declared content type. Raster images are decoded and re-encoded (metadata
 * dropped, at most 1024 px on the long side, favicons 64 px square). SVG is sanitised with an
 * allowlist and then rasterised, so no SVG is ever stored or served.
 */
export async function processBrandImage(bytes: Buffer, slot: BrandSlot): Promise<Buffer> {
  const media = detectMediaType(bytes);
  if (!media || !ACCEPTED.has(media.kind)) {
    throw new BrandImageError("unsupported_type", "Use a PNG, JPEG, WebP or SVG image.");
  }
  if (media.kind === "svg") return isolatedSvg(bytes, slot);
  try {
    const image = sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" });
    return await toPng(image.rotate(), slot);
  } catch (err) {
    const text = err instanceof Error ? err.message : "";
    throw new BrandImageError(
      "invalid_image",
      /pixel limit/i.test(text)
        ? "The image has too many pixels. Use one under about 25 megapixels."
        : "The image could not be read.",
    );
  }
}
