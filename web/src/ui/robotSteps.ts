/** The robot that stands for an AI at work. `plain` is for AI work without a role of its own. */
export type RobotRole = "writer" | "seo" | "images" | "editor" | "researcher" | "plain";

/**
 * The job steps in which a model works, by job type. This is the only place that decides whether
 * a step is shown as AI: a step that is not listed (uploads, syncs, saving, link checks) is not.
 * The name of a step ends at the first space or colon, so "page" also covers "page:3".
 */
const AI_STEPS: Record<string, Record<string, RobotRole>> = {
  "article.write": { Write: "writer", SEO: "seo", Images: "images", Edit: "editor" },
  "article.rewrite": { Plan: "writer", Rewrite: "writer" },
  "images.generate": { generate: "images" },
  "images.catalogue": { describe: "images" },
  "ideas.generate": {
    candidates: "researcher",
    judge: "researcher",
    "refresh-angles": "researcher",
  },
  "playbook.research": { page: "researcher", item: "researcher", pick: "researcher" },
  "playbook.sources": { search: "researcher" },
  "learning.observe": { observe: "researcher" },
  "learning.propose": { group: "researcher" },
  "signals.rebuild": { expand: "plain", group: "plain", name: "plain" },
  "voice.distill": { distill: "plain" },
};

/** The robot of one job step, or null when no model works in it. */
export function robotFor(jobType: string, step: string | null | undefined): RobotRole | null {
  return AI_STEPS[jobType]?.[step?.split(/[ :]/, 1)[0] ?? ""] ?? null;
}
