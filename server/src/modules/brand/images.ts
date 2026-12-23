import { BRAND_FAVICON_PX, BRAND_LOGO_MAX_PX, type BrandSlot } from "@scp/shared/brand";
import sharp, { type Sharp } from "sharp";
import { detectMediaType } from "../../lib/media.js";
import { SvgError, sanitizeSvg, sizeSvg } from "./svg.js";

/** Pixel limit for decoding an uploaded raster image (about 25 megapixels). */
const MAX_INPUT_PIXELS = 25_000_000;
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
  const favicon = slot === "favicon";
  try {
    let pipeline: Sharp;
    if (media.kind === "svg") {
      const clean = sanitizeSvg(bytes);
      const longSide = favicon ? 256 : BRAND_LOGO_MAX_PX;
      pipeline = sharp(Buffer.from(sizeSvg(clean, longSide)), {
        limitInputPixels: MAX_INPUT_PIXELS,
        failOn: "error",
      });
    } else {
      pipeline = sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" }).rotate();
    }
    const resized = favicon
      ? pipeline.resize(BRAND_FAVICON_PX, BRAND_FAVICON_PX, {
          fit: "contain",
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        })
      : pipeline.resize(BRAND_LOGO_MAX_PX, BRAND_LOGO_MAX_PX, {
          fit: "inside",
          withoutEnlargement: true,
        });
    return await resized.png({ compressionLevel: 9 }).toBuffer();
  } catch (err) {
    if (err instanceof SvgError) throw new BrandImageError("invalid_image", err.message);
    const text = err instanceof Error ? err.message : "";
    throw new BrandImageError(
      "invalid_image",
      /pixel limit/i.test(text)
        ? "The image has too many pixels. Use one under about 25 megapixels."
        : "The image could not be read.",
    );
  }
}
