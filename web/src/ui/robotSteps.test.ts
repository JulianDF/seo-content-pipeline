import { describe, expect, it } from "vitest";
import { robotFor } from "./robotSteps.js";

describe("robotFor", () => {
  it("gives each AI step of an article its own robot", () => {
    const roles = ["Write", "SEO", "Images", "Edit"].map((s) => robotFor("article.write", s));
    expect(roles).toEqual(["writer", "seo", "images", "editor"]);
  });

  it("reads a step name up to the first space or colon", () => {
    expect(robotFor("article.rewrite", "Rewrite common-mistakes")).toBe("writer");
    expect(robotFor("playbook.research", "page:3")).toBe("researcher");
    expect(robotFor("ideas.generate", "refresh-angles")).toBe("researcher");
  });

  it("gives no robot to steps in which no model works", () => {
    expect(robotFor("article.write", "Ready")).toBeNull();
    expect(robotFor("ideas.generate", "store")).toBeNull();
    // The step names of a push must not be taken for the ones of an article.
    expect(robotFor("wordpress.push", "images")).toBeNull();
    expect(robotFor("wordpress.push", "seo")).toBeNull();
    expect(robotFor("wordpress.sync", "page:1")).toBeNull();
    expect(robotFor("article.write", null)).toBeNull();
  });
});
