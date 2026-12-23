import { ideasSummarySchema } from "@scp/shared/ideas";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import type { NavKey } from "../app/nav.js";
import { api } from "./client.js";
import { qk } from "./keys.js";

const totalOnly = z.object({ total: z.number().int() });

export type NavCounts = Partial<Record<NavKey, number>>;

/**
 * The counts shown next to each navigation item: things waiting for the editor.
 * One hook, one cache entry. Page engineers add their source here (keep each one cheap) and
 * invalidate `qk.nav.counts()` after mutations that change a count.
 * A failing source leaves its count out; it never breaks the navigation.
 */
export function useNavCounts(): NavCounts {
  const query = useQuery({
    queryKey: qk.nav.counts(),
    staleTime: 60_000,
    refetchInterval: 120_000,
    retry: false,
    queryFn: async ({ signal }): Promise<NavCounts> => {
      const [ideas, review, proposals, style] = await Promise.allSettled([
        api.get("/api/ideas/summary", ideasSummarySchema, { signal }),
        api.get("/api/articles", totalOnly, { signal, query: { status: "review" } }),
        api.get("/api/playbook/proposals", z.object({ proposals: z.array(z.unknown()) }), {
          signal,
          query: { status: "pending" },
        }),
        api.get("/api/style-guide", z.object({ pending_proposals: z.number() }), { signal }),
      ]);
      const counts: NavCounts = {};
      if (ideas.status === "fulfilled") counts.ideas = ideas.value.counts.open;
      // drafts: what waits for the editor, the drafts to review.
      if (review.status === "fulfilled") counts.drafts = review.value.total;
      // playbook: proposed rule changes waiting for an admin's decision.
      if (proposals.status === "fulfilled") counts.playbook = proposals.value.proposals.length;
      // styleGuide: learned style changes waiting for an admin's decision.
      if (style.status === "fulfilled") counts.styleGuide = style.value.pending_proposals;
      return counts;
    },
  });
  return query.data ?? {};
}
