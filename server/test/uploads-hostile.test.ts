import ExcelJS from "exceljs";
import JSZip from "jszip";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WordPressClient } from "../src/connectors/wordpress/client.js";
import { blockedReason } from "../src/lib/fetch.js";
import { IsolatedLimitError, runIsolated } from "../src/lib/isolated.js";
import { checkZipSize, ZipLimitError } from "../src/lib/zip.js";
import { processBrandImage } from "../src/modules/brand/images.js";
import { sanitizeSvg } from "../src/modules/brand/svg.js";
import { applyMapping, columnDecimalMark, parseNumber } from "../src/modules/signals/importer.js";
import { MAX_ROWS, parseReport, tableFromRows } from "../src/modules/signals/parse.js";
import { fileToText } from "../src/modules/site/document-text.js";
import { createTestApp, multipartBody, type TestApp } from "./app.js";

/** Small files that used to hold the server for minutes or fill its memory. */

const TASKS = new URL("./isolated-tasks.ts", import.meta.url).href;

/** Runs `work` and returns the longest time the event loop of this process was held. */
async function longestStall(work: () => Promise<unknown>): Promise<number> {
  let longest = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  }, 20);
  await work();
  longest = Math.max(longest, performance.now() - last);
  clearInterval(timer);
  return longest;
}

function timed<T>(work: () => T): { ms: number; result: T } {
  const start = performance.now();
  const result = work();
  return { ms: performance.now() - start, result };
}

describe("runIsolated", () => {
  it("returns plain data and Buffers, and passes no secrets on", async () => {
    const value = { a: [1, "x"], b: Buffer.from("hi") };
    const back = await runIsolated<typeof value>(TASKS, "echo", [value]);
    expect(back.a).toEqual([1, "x"]);
    expect(Buffer.from(back.b).toString()).toBe("hi");
    process.env.TEST_SECRET = "x";
    expect(await runIsolated(TASKS, "secretsSeen", [])).toEqual([]);
    delete process.env.TEST_SECRET;
  });

  it("stops a task at its deadline and at its memory limit, and then runs the next one", async () => {
    const spin = runIsolated(TASKS, "spin", [], { timeoutMs: 1500 });
    const fill = runIsolated(TASKS, "fillMemory", [], { memoryMb: 64 });
    const next = runIsolated(TASKS, "echo", ["alive"]);
    await expect(spin).rejects.toEqual(new IsolatedLimitError("time"));
    await expect(fill).rejects.toEqual(new IsolatedLimitError("memory"));
    expect(await next).toBe("alive");
  });

  it("reports a broken task as an error, not as a limit", async () => {
    await expect(runIsolated(TASKS, "fail", [])).rejects.toThrow(/task broke/);
    await expect(runIsolated(TASKS, "missing", [])).rejects.not.toBeInstanceOf(IsolatedLimitError);
  });
});

const svg = (inner: string, prolog = "") =>
  Buffer.from(
    `${prolog}<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${inner}</svg>`,
  );
const RECT = '<rect width="100" height="100" fill="#e07a1f"/>';

describe("SVG logos", () => {
  it("reads a long prolog in linear time", () => {
    const comments = `<?xml version="1.0"?>${"<!---->".repeat(20_000)}`;
    const bad = timed(() => {
      try {
        sanitizeSvg(Buffer.from(`${comments}<svgx`));
      } catch (err) {
        return (err as Error).message;
      }
      return "";
    });
    expect(bad.result).toMatch(/does not start with an <svg>/);
    expect(bad.ms).toBeLessThan(1000);
    expect(sanitizeSvg(svg(RECT, `${comments}\n`)).svg).toContain("<rect");
  });

  it("checks long attribute values in linear time", () => {
    const digits = "1".repeat(400_000);
    const cases = [
      svg(`<g transform="${"scale(1)  ".repeat(300)}!">${RECT}</g>`),
      svg(`${`<rect width="${"1".repeat(3900)}!" height="1"/>`.repeat(120)}${RECT}`),
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9" width="${digits}!">${RECT}</svg>`,
      ),
    ];
    for (const file of cases) {
      const { ms, result } = timed(() => sanitizeSvg(file).svg);
      expect(ms).toBeLessThan(1000);
      expect(result).not.toContain("!");
    }
  });

  it("keeps valid transform lists and drops broken ones", () => {
    const kept = (value: string) =>
      sanitizeSvg(svg(`<g transform="${value}">${RECT}</g>`)).svg.includes("transform=");
    for (const ok of ["scale(2)", "translate(1,2) rotate(45 5 5)", "scale(1), skewX (3)"]) {
      expect(kept(ok)).toBe(true);
    }
    for (const bad of ["scale(2", "scale(2) x", "spin(1)", ",scale(1)", "scale(url(a))"]) {
      expect(kept(bad)).toBe(false);
    }
  });

  it("refuses a <use> of something that has a <use> in it, and keeps a flat one", () => {
    const flat = '<path id="p" d="M0 0L9 9"/><mask id="m"><use href="#p"/></mask><use href="#p"/>';
    expect(sanitizeSvg(svg(flat)).svg.match(/<use/g)).toHaveLength(2);
    const nested = `<g id="a">${RECT}</g><g id="b"><g><use href="#a"/></g></g><use href="#b"/>`;
    expect(() => sanitizeSvg(svg(nested))).toThrow(/Nested <use>/);
    expect(() => sanitizeSvg(svg(`${RECT}<use id="s" href="#s"/>`))).toThrow(/Nested <use>/);
  });

  it("gives up on a drawing that takes too long, and the next logo works", async () => {
    // Each mask is drawn four times by the next one.
    const levels = Array.from(
      { length: 12 },
      (_, i) =>
        `<mask id="m${i + 1}">${`<rect width="100" height="100" fill="#fff" mask="url(#m${i})"/>`.repeat(4)}</mask>`,
    ).join("");
    const file = svg(
      `<mask id="m0">${RECT}</mask>${levels}<rect width="9" height="9" mask="url(#m12)"/>`,
    );
    await expect(processBrandImage(file, "light")).rejects.toMatchObject({ code: "invalid_image" });
    const png = await processBrandImage(svg(RECT), "light");
    expect((await sharp(png).metadata()).width).toBe(1024);
  });
});

async function workbook(patchSheet?: (xml: string) => string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("data");
  ws.addRow(["Keyword", "Volume", "Seen", "Note"]);
  ws.addRow(["red shoes", 1200, new Date(Date.UTC(2026, 0, 5)), "both"]);
  ws.addRow([
    { text: "boots", hyperlink: "https://example.com" },
    { formula: "1+1", result: 2 },
  ]);
  ws.mergeCells("C3:D3");
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  if (!patchSheet) return buf;
  const zip = await JSZip.loadAsync(buf);
  const path = "xl/worksheets/sheet1.xml";
  zip.file(path, patchSheet((await zip.file(path)?.async("string")) ?? ""));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

/** An archive whose one entry unpacks to `bytes` zeros but declares `declared` bytes. */
async function lyingZip(bytes: number, declared: number): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("word/document.xml", Buffer.alloc(bytes));
  const out = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  for (let i = 0; i + 4 <= out.length; i++) {
    const sig = out.readUInt32LE(i);
    if (sig === 0x02014b50) out.writeUInt32LE(declared, i + 24);
    if (sig === 0x04034b50) out.writeUInt32LE(declared, i + 22);
  }
  return out;
}

describe("spreadsheets and CSV files", () => {
  it("refuses a wide header before it fills the rows", () => {
    const rows = [Array.from({ length: 3000 }, (_, i) => `c${i}`)];
    for (let i = 0; i < 7000; i++) rows.push(["a", "b"]);
    const before = process.memoryUsage().heapUsed;
    const { ms, result } = timed(() => {
      try {
        tableFromRows("csv", rows);
      } catch (err) {
        return (err as Error).message;
      }
      return "";
    });
    expect(result).toMatch(/too large/);
    expect(ms).toBeLessThan(500);
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(50_000_000);
  });

  it("refuses too many rows or cells instead of cutting the file", async () => {
    const long = Buffer.from("a,b\n".repeat(MAX_ROWS + 5));
    await expect(parseReport("a.csv", long)).rejects.toThrow(/at most 60000 rows/);
    const row = Array.from({ length: 199 }, () => "1").join(",");
    const wide = Buffer.from(`${row}\n`.repeat(20_000));
    await expect(parseReport("a.csv", wide)).rejects.toThrow(/3000000 cells/);
  });

  it("refuses a merged range over the whole sheet and leaves the server responsive", async () => {
    const merge = (attr: string) => (xml: string) =>
      xml.replace(/<mergeCells.*<\/mergeCells>/, `<mergeCells>${attr}</mergeCells>`);
    const plain = await workbook(merge('<mergeCell ref="A1:XFD1048576"/>'));
    expect(plain.length).toBeLessThan(20_000);
    await expect(parseReport("a.xlsx", plain)).rejects.toThrow(/merged ranges/);
    // Written so that the early check misses it: the memory limit has to stop it.
    const hidden = await workbook(merge('<mergeCell x="1" ref="A1:XFD1048576"/>'));
    const before = process.memoryUsage().rss;
    const stall = await longestStall(() =>
      expect(parseReport("a.xlsx", hidden)).rejects.toThrow(/too much time or memory/),
    );
    expect(stall).toBeLessThan(2000);
    expect(process.memoryUsage().rss - before).toBeLessThan(200_000_000);
  });

  it("does not expand an input rule over the whole sheet", async () => {
    const file = await workbook((xml) =>
      xml.replace(
        "</mergeCells>",
        '</mergeCells><dataValidations count="1"><dataValidation type="list" sqref="A1:XFD1048576"><formula1>"a"</formula1></dataValidation></dataValidations>',
      ),
    );
    expect((await parseReport("a.xlsx", file)).rows).toHaveLength(2);
  });

  it("reads normal workbooks as before: dates, links, formulas and merged cells", async () => {
    const t = await parseReport("a.xlsx", await workbook());
    expect(t.columns).toEqual(["Keyword", "Volume", "Seen", "Note"]);
    expect(t.rows).toEqual([
      ["red shoes", "1200", "2026-01-05", "both"],
      ["boots", "2", "", ""],
    ]);
  });
});

describe("zip archives", () => {
  it("stops unpacking at the declared size", async () => {
    const file = await lyingZip(100_000_000, 1004);
    expect(file.length).toBeLessThan(200_000);
    const { ms } = timed(() => expect(() => checkZipSize(file)).toThrow(ZipLimitError));
    expect(ms).toBeLessThan(500);
    await expect(fileToText("a.docx", file)).rejects.toMatchObject({
      statusCode: 400,
      code: "unreadable_document",
    });
    await expect(parseReport("a.xlsx", file)).rejects.toMatchObject({ code: "unreadable_file" });
  });

  it("refuses an archive with more entries than it counts", async () => {
    const zip = new JSZip();
    zip.file("a", "1");
    zip.file("b", "2");
    const file = await zip.generateAsync({ type: "nodebuffer" });
    file.writeUInt16LE(1, file.length - 12);
    expect(() => checkZipSize(file)).toThrow(ZipLimitError);
  });
});

describe("number formats in audience files", () => {
  const volumes = (cells: string[]) =>
    applyMapping(
      {
        format: "csv",
        columns: ["Term", "Vol"],
        rows: cells.map((c, i) => [`t${i}`, c]),
        hasHeader: true,
      },
      { term: "Term", kind: { fixed: "keyword" }, volume: "Vol" },
      "en",
    ).rows.map((r) => r.volume);

  it("reads thousands with a dot or a comma in a volume column", () => {
    expect(volumes(["12.500", "1.200", "880", "1.234.567"])).toEqual([12500, 1200, 880, 1234567]);
    expect(volumes(["12,500", "1,200", "880"])).toEqual([12500, 1200, 880]);
    expect(volumes(["12 500", "1.2K", "0"])).toEqual([12500, 1200, 0]);
  });

  it("follows the column when it shows its decimal mark", () => {
    expect(volumes(["12.500", "3.5"])).toEqual([13, 4]);
    expect(volumes(["12,500", "3,5"])).toEqual([13, 4]);
    expect(volumes(["1.234,5", "12.500"])).toEqual([1235, 12500]);
    expect(volumes(["1,234.5", "12,500"])).toEqual([1235, 12500]);
  });

  it("does not guess for scores, except from the column", () => {
    expect(columnDecimalMark(["0,450", "12,5"])).toBe(",");
    expect(columnDecimalMark(["12.500", "80"])).toBeNull();
    expect(columnDecimalMark(["1.5", "1,5"])).toBeNull();
    expect(parseNumber("12.500")).toBe(12.5);
    expect(parseNumber("0,450", { mark: "," })).toBe(0.45);
    expect(parseNumber("1.200", { mark: "," })).toBe(1200);
  });
});

describe("blockedReason", () => {
  it("blocks cloud-internal addresses, also inside IPv6 forms, and unassigned IPv6", () => {
    for (const address of [
      "168.63.129.16",
      "::ffff:168.63.129.16",
      "::ffff:a83f:8110",
      "64:ff9b::a83f:8110",
      "64:ff9b:1::a9fe:a9fe",
      "2002:a83f:8110::1",
      "169.254.169.254",
      "169.254.170.23",
      "100.100.100.200",
      "192.0.0.192",
      "fd00:ec2::254",
      "fd20:ce::254",
      "4000::1",
    ]) {
      expect(blockedReason(address), address).not.toBeNull();
    }
    for (const address of ["1.1.1.1", "168.63.129.17", "2606:4700:4700::1111"]) {
      expect(blockedReason(address), address).toBeNull();
    }
  });
});

describe("WordPress version on the home page", () => {
  const versionOf = async (html: string) => {
    const client = new WordPressClient({
      baseUrl: "http://wp.test",
      username: "u",
      applicationPassword: "p",
      fetchImpl: async () => new Response(html, { headers: { "content-type": "text/html" } }),
    });
    return (client as unknown as { detectVersion(): Promise<string | null> }).detectVersion();
  };

  it("reads the generator tag, whatever the order of its attributes", async () => {
    expect(await versionOf('<meta name="generator" content="WordPress 6.8.1" />')).toBe("6.8.1");
    expect(await versionOf("<meta content='WordPress 7.0-beta1' name='Generator'>")).toBe(
      "7.0-beta1",
    );
    expect(await versionOf('<meta name="generator" content="Other 1.0">')).toBeNull();
  });

  it("is not slowed down by a hostile page", async () => {
    const page = "<meta name='generator' ".repeat(2000);
    const start = performance.now();
    expect(await versionOf(page)).toBeNull();
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("upload routes", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.cleanup();
  });

  const upload = (url: string, filename: string, data: Buffer, fields = {}) =>
    t.inject("admin", {
      method: "POST",
      url,
      ...multipartBody(fields, { name: "file", filename, data }),
    });

  it("answers hostile files with a readable 400", async () => {
    const lying = await lyingZip(60_000_000, 1004);
    const report = await upload("/api/signals/preview", "a.xlsx", lying);
    expect(report.statusCode).toBe(400);
    expect(report.json()).toMatchObject({ error: "unreadable_file" });
    const document = await upload("/api/site/documents", "a.docx", lying, { kind: "other" });
    expect(document.statusCode).toBe(400);
    expect(document.json()).toMatchObject({ error: "unreadable_document" });
    const logo = await upload(
      "/api/brand/logo?slot=light",
      "a.svg",
      svg(`<g id="b"><use href="#c"/></g><g id="c">${RECT}</g><use href="#b"/>`),
    );
    expect(logo.statusCode).toBe(400);
    expect(logo.json()).toMatchObject({ error: "invalid_image" });
  });
});
