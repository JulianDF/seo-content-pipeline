import type { PushBody } from "@scp/shared/articles";
import type { Db } from "../../db/client.js";
import type { Tx } from "../articles/edit-lock.js";
import { type ArticleRow, getCurrentVersionRow } from "../articles/service.js";

/**
 * The server-side push gate. Only technical conditions refuse a push; nothing editorial does.
 * The AI editor's verdict, open comments and the measurements (missing alt text included) are
 * shown to the person, who decides.
 *
 * Refusals (409):
 * - `no_content`: the article has no text.
 * - `stale_version`: the body's `base_revision` is not the current revision (someone changed
 *   the article after the person looked at it). `current_revision` is returned.
 */
export type GateResult = { ok: true } | { ok: false; body: Record<string, unknown> };

export async function pushGate(
  db: Db | Tx,
  article: ArticleRow,
  body: PushBody,
): Promise<GateResult> {
  const current = await getCurrentVersionRow(db, article);
  if (!current) return { ok: false, body: { error: "no_content" } };
  if (body.base_revision !== undefined && body.base_revision !== article.revision) {
    return { ok: false, body: { error: "stale_version", current_revision: article.revision } };
  }
  return { ok: true };
}
