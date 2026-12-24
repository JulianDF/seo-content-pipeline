import { describe, expect, it } from "vitest";
import { addDays, pacificDate, splitRange } from "../src/modules/performance/dates.js";
import {
  bootstrapMedianDiff,
  changeConfidence,
  confidenceFor,
  median,
  spread,
} from "../src/modules/performance/stats.js";
import {
  buildPostIndex,
  matchPostId,
  normalizeKeyword,
  normalizePageUrl,
} from "../src/modules/performance/urls.js";

describe("page address normalisation", () => {
  it("treats http and https, trailing slash, host case, fragments and tracking as the same page", () => {
    const base = normalizePageUrl("https://Example.TEST/guide/soil");
    expect(base).toBe("example.test/guide/soil");
    for (const v of [
      "http://example.test/guide/soil/",
      "https://example.test/guide/soil#section-2",
      "https://example.test/guide/soil?utm_source=x&utm_medium=y&gclid=1&fbclid=2",
      "https://EXAMPLE.test/guide/soil/?utm_campaign=z#a",
    ]) {
      expect(normalizePageUrl(v)).toBe(base);
    }
  });

  it("keeps other parameters (plain permalinks) in a stable order and distinguishes hosts", () => {
    expect(normalizePageUrl("https://example.test/?p=12&utm_source=a")).toBe("example.test/?p=12");
    expect(normalizePageUrl("https://example.test/?b=1&a=2")).toBe("example.test/?a=2&b=1");
    expect(normalizePageUrl("https://www.example.test/a")).not.toBe(
      normalizePageUrl("https://example.test/a"),
    );
    expect(normalizePageUrl("https://example.test")).toBe("example.test/");
  });

  it("compares percent-encoded and decoded paths and rejects other schemes", () => {
    expect(normalizePageUrl("https://example.test/caf%C3%A9")).toBe(
      normalizePageUrl("https://example.test/café"),
    );
    expect(normalizePageUrl("ftp://example.test/a")).toBeNull();
    expect(normalizePageUrl("not a url")).toBeNull();
  });

  it("matches a Search Console page to a post", () => {
    const index = buildPostIndex([
      { id: "p1", url: "https://example.test/a/" },
      { id: "p2", url: "https://example.test/b/" },
    ]);
    expect(matchPostId(index, "http://example.test/a?utm_source=news")).toBe("p1");
    expect(matchPostId(index, "https://example.test/c/")).toBeNull();
  });

  it("normalises keywords across case, punctuation, width and accents' case", () => {
    expect(normalizeKeyword("  How to GROW Tomatoes? ")).toBe("how to grow tomatoes");
    expect(normalizeKeyword("ＳＥＯ-tips")).toBe("seo tips");
    expect(normalizeKeyword("Éclair  recette")).toBe(normalizeKeyword("éclair recette"));
    expect(normalizeKeyword("מדריך   לגינה!")).toBe("מדריך לגינה");
  });
});

describe("confidence", () => {
  it("is low under 200 impressions in either period, high from 1000 in both", () => {
    expect(confidenceFor([199, 5000])).toBe("low");
    expect(confidenceFor([5000, 0])).toBe("low");
    expect(confidenceFor([200, 5000])).toBe("medium");
    expect(confidenceFor([999, 999])).toBe("medium");
    expect(confidenceFor([1000, 1000])).toBe("high");
    expect(confidenceFor([])).toBe("low");
  });
});

describe("confidence in a change of clicks", () => {
  const p = (clicks: number, impressions = 1000) => ({ clicks, impressions });
  it("is low when chance alone can explain the difference", () => {
    // 5 clicks apart with a standard error of 5.
    expect(changeConfidence(p(10), p(15))).toBe("low");
    expect(changeConfidence(p(0), p(0))).toBe("low");
  });
  it("needs two standard errors for medium and three for high", () => {
    expect(changeConfidence(p(50), p(75))).toBe("medium"); // 25 / 11.2 = 2.2
    expect(changeConfidence(p(50), p(100))).toBe("high"); // 50 / 12.2 = 4.1
    // Few impressions cap it.
    expect(changeConfidence(p(50, 300), p(100, 300))).toBe("medium");
    expect(changeConfidence(p(50, 100), p(100, 300))).toBe("low");
  });
  it("trusts a small change when there are very many clicks", () => {
    expect(changeConfidence(p(1000, 50_000), p(1010, 50_000))).toBe("medium"); // within 9%
    expect(changeConfidence(p(10_000, 500_000), p(10_050, 500_000))).toBe("high"); // within 3%
  });
});

describe("statistics", () => {
  it("computes median and quartiles", () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(spread([1, 2, 3, 4, 5])).toEqual({ median: 3, q1: 2, q3: 4 });
  });

  it("is deterministic with a seed and finds a clear difference", () => {
    const a = [50, 55, 60, 62, 64, 66, 70, 75, 80];
    const b = [10, 12, 15, 16, 18, 20, 22, 25, 30];
    const one = bootstrapMedianDiff(a, b, { resamples: 1000, seed: 7 });
    const two = bootstrapMedianDiff(a, b, { resamples: 1000, seed: 7 });
    expect(one).toEqual(two);
    expect(one.diff).toBe(46);
    expect(one.low).toBeGreaterThan(0);
  });

  it("spans zero for samples from the same spread", () => {
    const a = [10, 30, 20, 40, 15, 35, 25, 22];
    const b = [12, 28, 21, 38, 17, 33, 27, 20];
    const r = bootstrapMedianDiff(a, b, { resamples: 1000, seed: 3 });
    expect(r.low).toBeLessThan(0);
    expect(r.high).toBeGreaterThan(0);
  });
});

describe("dates", () => {
  it("adds days in UTC and splits ranges", () => {
    expect(addDays("2025-02-27", 3)).toBe("2025-03-02");
    expect(splitRange("2025-01-01", "2025-01-10", 4)).toEqual([
      { start: "2025-01-01", end: "2025-01-04" },
      { start: "2025-01-05", end: "2025-01-08" },
      { start: "2025-01-09", end: "2025-01-10" },
    ]);
  });
});

describe("pacificDate", () => {
  it("gives the Pacific calendar date of an instant, in winter and summer time", () => {
    expect(pacificDate(new Date("2026-01-15T03:00:00Z"))).toBe("2026-01-14");
    expect(pacificDate(new Date("2026-01-15T08:30:00Z"))).toBe("2026-01-15");
    expect(pacificDate(new Date("2026-07-15T06:59:00Z"))).toBe("2026-07-14");
    expect(pacificDate(new Date("2026-07-15T07:00:00Z"))).toBe("2026-07-15");
  });
});
