import { describe, expect, it } from "vitest";
import {
  countCharacters,
  countSentences,
  matcher,
  normalizeForMatch,
  wordTokens,
} from "../src/lib/text-match.js";

describe("text matching", () => {
  it("is case and diacritic insensitive", () => {
    expect(normalizeForMatch("Café CRÈME", "fr")).toBe("cafe creme");
    expect(normalizeForMatch("Straße", "de")).toBe("strasse");
    expect(normalizeForMatch("İstanbul", "tr")).toBe("istanbul");
    expect(normalizeForMatch("שָׁלוֹם", "he")).toBe("שלום");
    expect(normalizeForMatch("مَدْرَسَة", "ar")).toBe("مدرسة");
    // Japanese voicing marks are kept: か and が are different.
    expect(normalizeForMatch("が", "ja")).toBe("が");
    // Indic vowel signs are part of the word.
    expect(normalizeForMatch("हिंदी", "hi")).toBe("हिंदी");
  });

  it("matches multi-word keywords in order with up to two words between", () => {
    const m = matcher("best running shoes", "en");
    expect(m.find(wordTokens("The best running shoes", "en"))).toBe(1);
    expect(m.find(wordTokens("best trail running for shoes", "en"))).toBe(0);
    expect(m.find(wordTokens("best of all the running shoes", "en"))).toBe(-1);
    expect(m.find(wordTokens("shoes running best", "en"))).toBe(-1);
  });

  it("handles Hebrew and Arabic clitic prefixes", () => {
    expect(matcher("כלב", "he").find(wordTokens("ראיתי את הכלב", "he"))).toBe(2);
    expect(matcher("كتاب", "ar").find(wordTokens("قرأت الكتاب", "ar"))).toBe(1);
    // A longer prefix of other letters is a different word.
    expect(matcher("כלב", "he").find(wordTokens("אאאכלב", "he"))).toBe(-1);
  });

  it("matches CJK keywords whatever the segmentation", () => {
    expect(matcher("東京旅行", "ja").find(wordTokens("東京旅行のコツを紹介", "ja"))).toBe(0);
    expect(matcher("咖啡", "zh").find(wordTokens("我们喜欢喝咖啡", "zh"))).toBeGreaterThan(0);
  });

  it("matches accented keywords against plain text and RTL text in titles", () => {
    expect(
      matcher("cafe paris", "fr").find(wordTokens("Le meilleur café à Paris", "fr")),
    ).toBeGreaterThanOrEqual(0);
    expect(matcher("café", "fr").find(wordTokens("Thé vert", "fr"))).toBe(-1);
    expect(
      matcher("לאלף כלב", "he").find(wordTokens("איך לאלף את הכלב שלך", "he")),
    ).toBeGreaterThanOrEqual(0);
  });
});

describe("counting", () => {
  it("counts characters as grapheme clusters", () => {
    expect(countCharacters("A good title")).toBe(12);
    expect(countCharacters("שָׁלוֹם")).toBe(4);
    expect(countCharacters("東京旅行")).toBe(4);
    expect(countCharacters("")).toBe(0);
  });

  it("counts sentences in several scripts", () => {
    expect(countSentences("One. Two.", "en")).toBe(2);
    expect(countSentences("One. Two. Three?", "en")).toBe(3);
    expect(countSentences("これは一つ。これは二つ。これは三つ。", "ja")).toBe(3);
    expect(countSentences("זה אחד. זה שניים. זה שלוש.", "he")).toBe(3);
  });
});
