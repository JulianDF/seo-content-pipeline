import * as cheerio from "cheerio";

// The node types come from cheerio's own API, so this file needs no direct domhandler import.
type AnyNode = ReturnType<cheerio.CheerioAPI["root"]>[number]["children"][number];
type Element = Extract<AnyNode, { tagName: string }>;

/**
 * A small HTML-to-Markdown converter for sanitised article HTML (the tags `sanitizeArticleHtml`
 * allows): headings, paragraphs, lists, links, emphasis, blockquotes, images, tables and code.
 * Text in any script, including right-to-left scripts, passes through unchanged.
 */

function escapeText(s: string): string {
  return s.replace(/([\\`*_[\]<>|])/g, "\\$1");
}

function isElement(n: AnyNode): n is Element {
  return n.type === "tag";
}

function inline(nodes: readonly AnyNode[]): string {
  let out = "";
  for (const n of nodes) {
    if (n.type === "text") {
      out += escapeText(n.data.replace(/\s+/g, " "));
      continue;
    }
    if (!isElement(n)) continue;
    const inner = () => inline(n.children);
    switch (n.tagName) {
      case "strong":
        out += wrap("**", inner());
        break;
      case "em":
        out += wrap("*", inner());
        break;
      case "code":
        out += codeSpan(textOf(n));
        break;
      case "a": {
        const href = n.attribs.href ?? "";
        const text = inner().trim();
        out += href ? `[${text || href}](${href.replace(/[()\s]/g, encodeURIComponent)})` : text;
        break;
      }
      case "img":
        out += image(n);
        break;
      case "br":
        out += "  \n";
        break;
      default:
        out += inner();
    }
  }
  return out;
}

function wrap(mark: string, s: string): string {
  const t = s.trim();
  if (t === "") return s;
  const lead = s.startsWith(" ") ? " " : "";
  const trail = s.endsWith(" ") ? " " : "";
  return `${lead}${mark}${t}${mark}${trail}`;
}

function codeSpan(s: string): string {
  const ticks = s.includes("`") ? "``" : "`";
  return `${ticks}${s}${ticks}`;
}

function image(n: Element): string {
  const alt = escapeText(n.attribs.alt ?? "");
  return `![${alt}](${(n.attribs.src ?? "").replace(/[()\s]/g, encodeURIComponent)})`;
}

function textOf(n: AnyNode): string {
  if (n.type === "text") return n.data;
  if (isElement(n)) return n.children.map(textOf).join("");
  return "";
}

function list(n: Element, depth: number): string {
  const ordered = n.tagName === "ol";
  const items = n.children.filter((c): c is Element => isElement(c) && c.tagName === "li");
  return items
    .map((li, i) => {
      const marker = ordered ? `${i + 1}.` : "-";
      const pad = "  ".repeat(depth);
      const own = inline(li.children.filter((c) => !(isElement(c) && isList(c)))).trim();
      const nested = li.children
        .filter((c): c is Element => isElement(c) && isList(c))
        .map((c) => list(c, depth + 1))
        .join("\n");
      return `${pad}${marker} ${own}${nested ? `\n${nested}` : ""}`;
    })
    .join("\n");
}

function isList(n: Element): boolean {
  return n.tagName === "ul" || n.tagName === "ol";
}

function table(n: Element, $: cheerio.CheerioAPI): string {
  const rows = $(n)
    .find("tr")
    .toArray()
    .map((tr) =>
      $(tr)
        .children("th,td")
        .toArray()
        .map((c) =>
          inline((c as Element).children)
            .trim()
            .replace(/\n/g, " "),
        ),
    )
    .filter((r) => r.length > 0);
  if (rows.length === 0) return "";
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => [...r, ...Array(width - r.length).fill("")];
  const [head, ...body] = rows.map(pad);
  const line = (r: string[]) => `| ${r.join(" | ")} |`;
  return [line(head ?? []), line(Array(width).fill("---")), ...body.map(line)].join("\n");
}

function blocks(nodes: readonly AnyNode[], $: cheerio.CheerioAPI): string[] {
  const out: string[] = [];
  let pendingInline: AnyNode[] = [];
  const flush = () => {
    const s = inline(pendingInline).trim();
    if (s) out.push(s);
    pendingInline = [];
  };
  for (const n of nodes) {
    if (!isElement(n)) {
      pendingInline.push(n);
      continue;
    }
    const tag = n.tagName;
    const heading = /^h([1-6])$/.exec(tag);
    if (heading) {
      flush();
      out.push(`${"#".repeat(Number(heading[1]))} ${inline(n.children).trim()}`);
    } else if (tag === "p") {
      flush();
      const s = inline(n.children).trim();
      if (s) out.push(s);
    } else if (tag === "ul" || tag === "ol") {
      flush();
      out.push(list(n, 0));
    } else if (tag === "blockquote") {
      flush();
      const inner = blocks(n.children, $).join("\n\n");
      out.push(
        inner
          .split("\n")
          .map((l) => (l ? `> ${l}` : ">"))
          .join("\n"),
      );
    } else if (tag === "pre") {
      flush();
      out.push(`\`\`\`\n${textOf(n).replace(/\n$/, "")}\n\`\`\``);
    } else if (tag === "table") {
      flush();
      out.push(table(n, $));
    } else if (tag === "hr") {
      flush();
      out.push("---");
    } else if (tag === "figure") {
      flush();
      out.push(...blocks(n.children, $));
    } else if (tag === "figcaption") {
      flush();
      const s = inline(n.children).trim();
      if (s) out.push(`*${s}*`);
    } else {
      pendingInline.push(n);
    }
  }
  flush();
  return out.filter((b) => b !== "");
}

export function htmlToMarkdown(html: string): string {
  const $ = cheerio.load(html, null, false);
  return `${blocks($.root().contents().toArray(), $).join("\n\n")}\n`;
}

/** A YAML front matter block. Values are JSON strings, which YAML reads as quoted strings. */
export function frontMatter(fields: Record<string, string>): string {
  const lines = Object.entries(fields).map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
  return `---\n${lines.join("\n")}\n---\n\n`;
}
