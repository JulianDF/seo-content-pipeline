import type { IdeaView } from "@scp/shared/ideas";
import { formatNumber, t } from "../../i18n/t.js";

/** Posts at least this similar are called out in the one-line evidence. */
const CLOSE_SIMILARITY = 0.8;

/** The post a refresh idea is about, as far as the evidence names it. */
export function refreshPost(idea: IdeaView): { title: string; url: string } | null {
  const ev = idea.evidence;
  if (ev.ranking_overlap)
    return { title: ev.ranking_overlap.post_title, url: ev.ranking_overlap.post_url };
  const first = ev.similar_posts[0];
  return first ? { title: first.title, url: first.url } : null;
}

/** The highest search volume among the idea's terms, or null when no term has a figure. */
export function topVolume(idea: IdeaView): number | null {
  let best: number | null = null;
  for (const term of idea.evidence.terms) {
    if (term.volume !== null && (best === null || term.volume > best)) best = term.volume;
  }
  return best;
}

/**
 * The evidence in plain words, as short facts. A number that is an estimate says so in the
 * same sentence, never only through colour.
 */
export function evidenceFacts(idea: IdeaView): string[] {
  const ev = idea.evidence;
  const facts: string[] = [];
  const volume = topVolume(idea);
  if (volume !== null) {
    facts.push(
      t(ev.estimated ? "ideas.why.volumeEstimated" : "ideas.why.volumeMeasured", {
        volume: formatNumber(volume),
      }),
    );
  } else if (ev.terms.length > 0) {
    facts.push(
      ev.terms.length === 1
        ? t("ideas.why.signal")
        : t("ideas.why.signals", { count: ev.terms.length }),
    );
  }
  const perf = ev.performance;
  if (perf && perf.clicks_before > 0) {
    const change = Math.round(
      ((perf.clicks_after - perf.clicks_before) / perf.clicks_before) * 100,
    );
    facts.push(
      change <= 0
        ? t("ideas.why.clicksDown", { percent: Math.abs(change), days: perf.period_days })
        : t("ideas.why.clicksUp", { percent: change, days: perf.period_days }),
    );
  }
  if (ev.ranking_overlap) {
    facts.push(t("ideas.why.ranks", { position: Math.round(ev.ranking_overlap.position) }));
  }
  const close = ev.similar_posts.filter((p) => p.similarity >= CLOSE_SIMILARITY).length;
  if (idea.kind === "new" && close > 0) {
    facts.push(close === 1 ? t("ideas.why.overlap") : t("ideas.why.overlaps", { count: close }));
  }
  return facts;
}
