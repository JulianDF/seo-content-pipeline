import type { BeforePush } from "@scp/shared/wordpress";
import { extractImages } from "../../lib/html.js";
import { type ArticleRow, getCurrentVersionRow } from "../articles/service.js";
import { type Ctx, getArticleImages } from "../images/service.js";
import { mediaFileFromSrc } from "./push.js";

/** What is open for one article before a person pushes it. Facts, never a refusal. */
export async function beforePush(
  ctx: Ctx,
  siteId: string,
  article: ArticleRow,
): Promise<BeforePush> {
  const html = (await getCurrentVersionRow(ctx.db, article))?.html ?? "";
  const slots = ((await getArticleImages(ctx, siteId, article.id)) ?? []).filter(
    (s) => s.image.altText.trim() === "",
  );
  // An image that is in a slot and in the text counts once, in its slot.
  const slotFiles = new Set(slots.map((s) => s.image.storagePath));
  const inText = extractImages(html)
    .filter((i) => i.alt.trim() === "")
    .map((i) => mediaFileFromSrc(i.src) ?? i.src)
    .filter((file) => !slotFiles.has(file));
  return {
    images_without_alt: {
      featured: slots.some((s) => s.slot === "featured"),
      sections: slots.filter((s) => s.slot !== "featured").length,
      text: new Set(inText).size,
    },
    refresh: article.kind === "refresh",
  };
}
