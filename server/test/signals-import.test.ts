import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { applyMapping, ImportError, parseNumber } from "../src/modules/signals/importer.js";
import {
  buildValueMap,
  heuristicMapping,
  proposeMapping,
  validateMappingColumns,
} from "../src/modules/signals/mapping.js";
import { FileParseError, parseReport, tableFromRows } from "../src/modules/signals/parse.js";
import { looksLikeQuestion, termKey } from "../src/modules/signals/text.js";

const csv = (s: string) => Buffer.from(s, "utf8");

describe("parseReport", () => {
  it("handles a BOM, quoted commas and blank lines", async () => {
    const t = await parseReport(
      "a.csv",
      csv('\uFEFFKeyword,Volume\n\n"shoes, red",100\n\nboots,50\n,\n'),
    );
    expect(t.columns).toEqual(["Keyword", "Volume"]);
    expect(t.rows).toEqual([
      ["shoes, red", "100"],
      ["boots", "50"],
    ]);
  });

  it("sniffs semicolon and tab delimiters", async () => {
    const semi = await parseReport("a.csv", csv("Keyword;Volume\nshoes;100\nboots;50\n"));
    expect(semi.columns).toEqual(["Keyword", "Volume"]);
    const tab = await parseReport("a.txt", csv("Keyword\tVolume\nshoes\t100\nboots\t50\n"));
    expect(tab.columns).toEqual(["Keyword", "Volume"]);
    expect(tab.rows).toHaveLength(2);
  });

  it("finds the header on the second row and skips the title line", async () => {
    const t = await parseReport(
      "a.csv",
      csv("Report for example.com\nKeyword,Volume\nshoes,100\nboots,50\n"),
    );
    expect(t.columns).toEqual(["Keyword", "Volume"]);
    expect(t.rows).toHaveLength(2);
  });

  it("reads UTF-16 with a byte order mark", async () => {
    const buf = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from("Keyword,Volume\nshoes,100\n", "utf16le"),
    ]);
    const t = await parseReport("a.csv", buf);
    expect(t.columns).toEqual(["Keyword", "Volume"]);
  });

  it("treats a single column as a keyword list, with or without a header", async () => {
    const plain = await parseReport("a.txt", csv("red shoes\nblue boots\n"));
    expect(plain.hasHeader).toBe(false);
    expect(plain.rows).toEqual([["red shoes"], ["blue boots"]]);
    const headed = await parseReport("a.csv", csv("Keywords\nred shoes\nblue boots\n"));
    expect(headed.hasHeader).toBe(true);
    expect(headed.rows).toEqual([["red shoes"], ["blue boots"]]);
  });

  it("makes blank and duplicate headers unique", () => {
    const t = tableFromRows("csv", [
      ["Keyword", "", "Keyword"],
      ["a", "b", "c"],
    ]);
    expect(t.columns).toEqual(["Keyword", "Column 2", "Keyword (2)"]);
  });

  it("reads the first non-empty sheet of an xlsx file", async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("empty");
    const ws = wb.addWorksheet("data");
    ws.addRow(["Query", "Impressions"]);
    ws.addRow(["shoes", 1200]);
    ws.addRow([{ richText: [{ text: "boots " }, { text: "men" }] }, 80]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const t = await parseReport("a.xlsx", buf);
    expect(t.columns).toEqual(["Query", "Impressions"]);
    expect(t.rows).toEqual([
      ["shoes", "1200"],
      ["boots men", "80"],
    ]);
  });

  it("rejects unknown types, broken xlsx and empty files", async () => {
    await expect(parseReport("a.pdf", csv("x"))).rejects.toMatchObject({
      code: "unsupported_file_type",
    });
    await expect(parseReport("a.xlsx", csv("not a zip"))).rejects.toBeInstanceOf(FileParseError);
    await expect(parseReport("a.csv", csv("  \n"))).rejects.toMatchObject({ code: "empty_file" });
  });
});

describe("mapping proposals", () => {
  const sparktoro = tableFromRows("csv", [
    ["item", "AFFINITY", "Type"],
    ["example.org", "85", "Websites"],
    ["@someone", "70", "Social accounts"],
    ["best running shoes", "60", "Search keywords"],
    ["#yoga", "55", "Hashtags"],
    ["a page", "40", "Ranking pages"],
    ["thing", "30", "Mystery"],
  ]);

  it("recognises the sparktoro preset case-insensitively", () => {
    const p = proposeMapping(sparktoro);
    expect(p.source).toBe("preset");
    expect(p.preset).toBe("sparktoro");
    expect(p.mapping?.term).toBe("item");
    expect(p.mapping?.weight).toEqual({ column: "AFFINITY", scale: "auto" });
    expect(p.mapping?.kind.value_map).toEqual({
      websites: "website",
      "social accounts": "account",
      "search keywords": "keyword",
      hashtags: "topic",
      "ranking pages": "page",
      mystery: "other",
    });
  });

  it("builds a value map from distinct values", () => {
    expect(buildValueMap(["Podcasts", "YouTube channels", "Subreddits", "podcasts"])).toEqual({
      podcasts: "account",
      "youtube channels": "account",
      subreddits: "account",
    });
  });

  it("maps a search console style report by header aliases", () => {
    const t = tableFromRows("csv", [
      ["Top queries", "Clicks", "Impressions", "CTR", "Position"],
      ["shoes", "1", "10", "10%", "3"],
    ]);
    const m = heuristicMapping(t);
    expect(m).toEqual({
      term: "Top queries",
      kind: { fixed: "keyword" },
      volume: "Impressions",
    });
  });

  it("maps volume, score and url, and never uses difficulty as a weight", () => {
    const t = tableFromRows("csv", [
      ["Keyword", "Avg. monthly searches", "Keyword Difficulty", "Relevance", "Landing page"],
      ["shoes", "1000", "30", "0.8", "https://example.com/shoes"],
    ]);
    const m = heuristicMapping(t);
    expect(m?.term).toBe("Keyword");
    expect(m?.volume).toBe("Avg. monthly searches");
    expect(m?.weight).toEqual({ column: "Relevance", scale: "auto" });
    expect(m?.url).toBe("Landing page");
    const onlyDifficulty = tableFromRows("csv", [
      ["Keyword", "Difficulty"],
      ["shoes", "30"],
    ]);
    expect(heuristicMapping(onlyDifficulty)?.weight).toBeUndefined();
  });

  it("uses a question header as a fixed question kind and a single column as keywords", () => {
    const q = tableFromRows("csv", [
      ["Questions", "Volume"],
      ["why sleep", "10"],
    ]);
    expect(heuristicMapping(q)?.kind).toEqual({ fixed: "question" });
    const one = tableFromRows("csv", [["red shoes"], ["blue boots"]]);
    expect(heuristicMapping(one)).toEqual({ term: "Term", kind: { fixed: "keyword" } });
  });

  it("returns none when no column looks like a term", () => {
    const t = tableFromRows("csv", [
      ["Foo", "Bar"],
      ["a", "b"],
    ]);
    expect(proposeMapping(t)).toEqual({ mapping: null, source: "none" });
  });

  it("flags mappings that name missing columns", () => {
    expect(
      validateMappingColumns({ term: "Nope", kind: { fixed: "keyword" } }, ["Keyword"]),
    ).toContain("Nope");
    expect(
      validateMappingColumns({ term: "Keyword", kind: { fixed: "keyword" } }, ["Keyword"]),
    ).toBeNull();
  });
});

describe("parseNumber", () => {
  it("reads common number notations", () => {
    expect(parseNumber("1,234")).toBe(1234);
    expect(parseNumber("1.234,5")).toBe(1234.5);
    expect(parseNumber("1,234.5")).toBe(1234.5);
    expect(parseNumber("0,45")).toBe(0.45);
    expect(parseNumber("45%")).toBe(45);
    expect(parseNumber("1.2K")).toBe(1200);
    expect(parseNumber("3M")).toBe(3_000_000);
    expect(parseNumber("1.234.567")).toBe(1234567);
    expect(parseNumber("n/a")).toBeNull();
    expect(parseNumber("")).toBeNull();
  });
});

function table(rows: string[][], columns = ["Term", "Score", "Vol"]) {
  return { format: "csv" as const, columns, rows, hasHeader: true };
}

describe("applyMapping", () => {
  const base = { term: "Term", kind: { fixed: "keyword" as const } };

  it("trims, drops empty terms and de-duplicates case-insensitively keeping the best weight", () => {
    const r = applyMapping(
      table([
        ["  Red Shoes ", "40", "100"],
        ["red shoes", "90", ""],
        ["", "50", ""],
        ["boots", "10", "5"],
      ]),
      { ...base, weight: { column: "Score", scale: "percent" }, volume: "Vol" },
      "en",
    );
    expect(r.rows.map((x) => [x.term, x.weight, x.volume])).toEqual([
      ["red shoes", 0.9, 100],
      ["boots", 0.1, 5],
    ]);
    expect(r.skipped).toEqual({ empty: 1, duplicates: 1, weight_missing: 0 });
  });

  it("de-duplicates with the language's case rules", () => {
    expect(termKey("ISPARTA", "tr")).toBe("ısparta");
    const r = applyMapping(table([["ISPARTA"], ["ısparta"]], ["Term"]), base, "tr");
    expect(r.rows).toHaveLength(1);
  });

  it("scales weights: fraction, percent, auto and rank", () => {
    const rows = [
      ["a", "0.5"],
      ["b", "0.25"],
      ["c", "1"],
    ];
    const w = (scale: "auto" | "percent" | "fraction" | "rank", data = rows) =>
      applyMapping(
        table(data, ["Term", "Score"]),
        { ...base, weight: { column: "Score", scale } },
        "en",
      ).rows.map((x) => x.weight);
    expect(w("fraction")).toEqual([0.5, 0.25, 1]);
    expect(w("auto")).toEqual([0.5, 0.25, 1]);
    expect(w("percent")).toEqual([0.005, 0.0025, 0.01]);
    const pct = [
      ["a", "80"],
      ["b", "20"],
    ];
    expect(w("auto", pct)).toEqual([0.8, 0.2]);
    const raw = [
      ["a", "1500"],
      ["b", "750"],
    ];
    expect(w("auto", raw)).toEqual([1, 0.5]);
    expect(w("rank")).toEqual([1, 2 / 3, 1 / 3]);
  });

  it("gives a missing weight cell 0.5 and counts it", () => {
    const r = applyMapping(
      table(
        [
          ["a", ""],
          ["b", "80"],
        ],
        ["Term", "Score"],
      ),
      { ...base, weight: { column: "Score", scale: "auto" } },
      "en",
    );
    expect(r.rows.map((x) => x.weight)).toEqual([0.5, 0.8]);
    expect(r.skipped.weight_missing).toBe(1);
  });

  it("uses the value map, unknown values and the fixed kind", () => {
    const t = table(
      [
        ["example.org", "Websites"],
        ["thing", "Mystery"],
      ],
      ["Term", "Type"],
    );
    const r = applyMapping(
      t,
      { term: "Term", kind: { column: "Type", value_map: { websites: "website" } } },
      "en",
    );
    expect(r.rows.map((x) => x.kind)).toEqual(["website", "other"]);
    const r2 = applyMapping(
      t,
      {
        term: "Term",
        kind: { column: "Type", value_map: { websites: "website" }, fixed: "topic" },
      },
      "en",
    );
    expect(r2.rows.map((x) => x.kind)).toEqual(["website", "topic"]);
  });

  it("turns question-like keywords into questions in several languages", () => {
    const kinds = (terms: string[], lang: string) =>
      applyMapping(
        table(
          terms.map((x) => [x]),
          ["Term"],
        ),
        base,
        lang,
      ).rows.map((x) => x.kind);
    expect(kinds(["how to sleep", "red shoes", "is yoga safe", "why?"], "en")).toEqual([
      "question",
      "keyword",
      "question",
      "question",
    ]);
    expect(kinds(["wie schlafe ich besser", "rote schuhe"], "de")).toEqual(["question", "keyword"]);
    expect(kinds(["איך לישון טוב", "נעליים"], "he")).toEqual(["question", "keyword"]);
    expect(looksLikeQuestion("كيف أنام", "ar")).toBe(true);
    expect(looksLikeQuestion("ما هو النوم؟", "ar")).toBe(true);
    // A bare question word is not a question.
    expect(looksLikeQuestion("how", "en")).toBe(false);
  });

  it("keeps remaining columns in extra and takes url", () => {
    const r = applyMapping(
      table([["a", "x", "http://u"]], ["Term", "Note", "Link"]),
      { ...base, url: "Link" },
      "en",
    );
    expect(r.rows[0]).toMatchObject({ url: "http://u", extra: { Note: "x" } });
  });

  it("enforces the 50,000 row cap with a clear error", () => {
    const rows = Array.from({ length: 50_001 }, (_, i) => [`term ${i}`]);
    expect(() => applyMapping(table(rows, ["Term"]), base, "en")).toThrow(ImportError);
    try {
      applyMapping(table(rows, ["Term"]), base, "en");
    } catch (e) {
      expect((e as ImportError).code).toBe("too_many_rows");
      expect((e as ImportError).message).toContain("50000");
    }
    expect(applyMapping(table(rows.slice(0, 50_000), ["Term"]), base, "en").rows).toHaveLength(
      50_000,
    );
  });

  it("rejects a missing column and an empty result", () => {
    expect(() =>
      applyMapping(table([["a"]], ["Term"]), { term: "Nope", kind: { fixed: "keyword" } }, "en"),
    ).toThrow(/Nope/);
    expect(() => applyMapping(table([[""]], ["Term"]), base, "en")).toThrow(/no rows/);
  });
});
