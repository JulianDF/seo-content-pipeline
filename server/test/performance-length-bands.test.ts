import { describe, expect, it } from "vitest";
import {
  bandOf,
  describeBand,
  lengthBands,
  lengthCuts,
  MIN_ARTICLES_FOR_LENGTH_BANDS,
} from "../src/modules/performance/length-bands.js";

const items = (words: Array<number | null>) => words.map((w, i) => ({ id: `a${i}`, words: w }));

describe("length bands from the site's own articles", () => {
  it("splits the word counts into thirds", () => {
    const words = [500, 600, 700, 1200, 1300, 1400, 2000, 2100, 2200];
    const cuts = lengthCuts(words);
    expect(cuts).toEqual({ medium_from: 1200, long_from: 2000 });
    expect(bandOf(1199, cuts as NonNullable<typeof cuts>)).toBe("short");
    expect(bandOf(1200, cuts as NonNullable<typeof cuts>)).toBe("medium");
    expect(bandOf(2000, cuts as NonNullable<typeof cuts>)).toBe("long");
    const b = lengthBands(items(words));
    expect([...b.byId.values()]).toEqual([
      "short",
      "short",
      "short",
      "medium",
      "medium",
      "medium",
      "long",
      "long",
      "long",
    ]);
  });

  it("differs from site to site: the cut points follow the data", () => {
    const small = lengthCuts([200, 250, 300, 400, 450, 500, 600, 650, 700]);
    const big = lengthCuts([2000, 2100, 2200, 3000, 3100, 3200, 4000, 4100, 4200]);
    expect(small).toEqual({ medium_from: 400, long_from: 600 });
    expect(big).toEqual({ medium_from: 3000, long_from: 4000 });
  });

  it("gives no band to anyone with too few articles", () => {
    const few = Array.from({ length: MIN_ARTICLES_FOR_LENGTH_BANDS - 1 }, (_, i) => 500 + i * 400);
    const b = lengthBands(items(few));
    expect(b.cuts).toBeNull();
    expect([...b.byId.values()].every((v) => v === null)).toBe(true);
    // At the minimum there are bands.
    expect(lengthBands(items([...few, 5000])).cuts).not.toBeNull();
  });

  it("gives no band when every article has the same length, or no word count", () => {
    expect(lengthCuts(Array.from({ length: 12 }, () => 1000))).toBeNull();
    const b = lengthBands(items([300, 500, 900, 1500, 2000, 2600, null]));
    expect(b.byId.get("a6")).toBeNull();
    expect(b.cuts).not.toBeNull();
  });

  it("describes a band in words on this site", () => {
    const cuts = { medium_from: 1200, long_from: 2000 };
    expect(describeBand("short", cuts)).toBe("under 1,200 words");
    expect(describeBand("medium", cuts)).toBe("1,200 to 1,999 words");
    expect(describeBand("long", cuts)).toBe("2,000 words or more");
  });
});
