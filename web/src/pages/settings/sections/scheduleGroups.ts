import type { JobView } from "../../../api/jobs.js";
import type { Schedule } from "../schemas.js";

/** The jobs shown without opening "Advanced", in this order. Every other key goes there. */
const PRIMARY_KEYS = [
  "ideas.topup",
  "playbook.research",
  "wordpress.sync",
  "performance.sync",
  "performance.propose_refreshes",
  "learning.propose",
];

export function splitSchedules(schedules: Schedule[]): {
  primary: Schedule[];
  advanced: Schedule[];
} {
  return {
    primary: PRIMARY_KEYS.flatMap((key) => schedules.filter((s) => s.key === key)),
    advanced: schedules.filter((s) => !PRIMARY_KEYS.includes(s.key)),
  };
}

/** What the closed "Advanced" line must say, so a problem is never hidden. */
export function summariseAdvanced(
  advanced: Schedule[],
  lastStatus: (schedule: Schedule) => JobView["status"] | undefined,
): { total: number; paused: number; failed: number } {
  return {
    total: advanced.length,
    paused: advanced.filter((s) => !s.enabled).length,
    failed: advanced.filter((s) => lastStatus(s) === "failed").length,
  };
}
