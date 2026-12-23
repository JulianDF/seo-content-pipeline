import { describe, expect, it } from "vitest";
import type { Schedule } from "../schemas.js";
import { splitSchedules, summariseAdvanced } from "./scheduleGroups.js";

const schedule = (key: string, enabled = true) => ({ key, enabled }) as Schedule;

describe("splitSchedules", () => {
  it("orders the main jobs and puts every other key, known or not, under Advanced", () => {
    const { primary, advanced } = splitSchedules(
      ["learning.propose", "signals.rebuild", "wordpress.sync", "something.new", "ideas.topup"].map(
        (key) => schedule(key),
      ),
    );
    expect(primary.map((s) => s.key)).toEqual([
      "ideas.topup",
      "wordpress.sync",
      "learning.propose",
    ]);
    expect(advanced.map((s) => s.key)).toEqual(["signals.rebuild", "something.new"]);
  });
});

describe("summariseAdvanced", () => {
  it("counts the paused jobs and those that failed last time", () => {
    const list = [schedule("a"), schedule("b", false), schedule("c", false)];
    const summary = summariseAdvanced(list, (s) => (s.key === "c" ? "failed" : undefined));
    expect(summary).toEqual({ total: 3, paused: 2, failed: 1 });
  });
});
