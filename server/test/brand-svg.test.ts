import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { processBrandImage } from "../src/modules/brand/images.js";
import { SvgError, sanitizeSvg, sizeSvg } from "../src/modules/brand/svg.js";

const wrap = (inner: string, attrs = 'viewBox="0 0 100 50"') =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${inner}</svg>`);
const GOOD = '<rect width="100" height="50" fill="#e07a1f"/>';

function clean(buf: Buffer): string {
  return sanitizeSvg(buf).svg;
}

describe("sanitizeSvg: kept", () => {
  it("keeps shapes, groups, gradients, clip paths, internal use and titles", () => {
    const out = clean(
      wrap(
        `<title>Logo</title><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient><clipPath id="c"><circle cx="5" cy="5" r="5"/></clipPath><path id="p" d="M0 0 L10 10 Z"/></defs><g clip-path="url(#c)" transform="translate(1,2)"><rect width="10" height="10" fill="url(#g)" style="stroke:#112233;stroke-width:2"/></g><use href="#p"/>`,
      ),
    );
    for (const part of [
      "<title>Logo</title>",
      "<linearGradient",
      "<clipPath",
      'fill="url(#g)"',
      'clip-path="url(#c)"',
      'xlink:href="#p"',
      'style="stroke:#112233;stroke-width:2"',
      'viewBox="0 0 100 50"',
    ]) {
      expect(out).toContain(part);
    }
  });

  it("rewrites the root with its own namespace and a computed size", () => {
    const c = sanitizeSvg(wrap(GOOD, 'width="200" height="100" onload="alert(1)"'));
    expect(c.svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(c.svg).not.toContain("onload");
    expect(c.svg).toContain('viewBox="0 0 200 100"');
    expect(sizeSvg(c, 1024)).toContain('width="1024" height="512"');
  });
});

describe("sanitizeSvg: hostile corpus", () => {
  const hostile: Record<string, string> = {
    "script tag": `${GOOD}<script>alert(1)</script>`,
    "script, mixed case": `${GOOD}<ScRiPt>alert(1)</ScRiPt>`,
    "onload on root": GOOD,
    "onclick on shape": '<rect width="9" height="9" onclick="alert(1)" onmouseover="x()"/>',
    "javascript: href on use": `${GOOD}<use href="javascript:alert(1)"/>`,
    "javascript: with entities": `${GOOD}<use xlink:href="&#106;avascript:alert(1)"/>`,
    "external use": `${GOOD}<use href="https://evil.example/x.svg#a"/>`,
    "file use": `${GOOD}<use xlink:href="file:///etc/passwd"/>`,
    "foreignObject with html": `${GOOD}<foreignObject width="10" height="10"><body xmlns="http://www.w3.org/1999/xhtml"><iframe src="https://evil.example"></iframe><img src=x onerror=alert(1)></body></foreignObject>`,
    "external image": `${GOOD}<image href="https://evil.example/track.png" width="10" height="10"/>`,
    "data image": `${GOOD}<image href="data:image/png;base64,AAAA" width="10" height="10"/>`,
    "style element with import": `<style>@import url(https://evil.example/a.css); rect{fill:url(https://evil.example/x)}</style>${GOOD}`,
    "style attribute with url":
      '<rect width="9" height="9" style="fill:url(https://evil.example/x);background:url(//evil.example)"/>',
    "fill url external": '<rect width="9" height="9" fill="url(https://evil.example/x#a)"/>',
    animation: `${GOOD}<animate attributeName="href" to="javascript:alert(1)"/><set attributeName="onload" to="alert(1)"/>`,
    animateTransform: `${GOOD}<animateTransform attributeName="transform" type="rotate" from="0" to="360"/>`,
    "text element": `${GOOD}<text x="1" y="1">hello</text>`,
    filter: `${GOOD}<filter id="f"><feImage href="https://evil.example/x"/></filter>`,
    anchor: `${GOOD}<a href="javascript:alert(1)"><rect width="5" height="5"/></a>`,
  };
  const FORBIDDEN =
    /script|onload|onclick|onmouseover|onerror|javascript|evil|file:|data:|<image|<style|foreignObject|<iframe|<animate|<set|<filter|<text|<a[ >]|@import|url\(\s*[^#\s)]/i;

  for (const [name, inner] of Object.entries(hostile)) {
    it(`neutralises: ${name}`, () => {
      const buf =
        name === "onload on root"
          ? Buffer.from(
              '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="alert(1)"><rect width="9" height="9"/></svg>',
            )
          : wrap(inner);
      expect(clean(buf)).not.toMatch(FORBIDDEN);
    });
  }

  it("refuses a processing instruction before the root", () => {
    expect(() =>
      sanitizeSvg(
        Buffer.from(
          `<?xml version="1.0"?><?xml-stylesheet href="https://evil.example/a.css"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${GOOD}</svg>`,
        ),
      ),
    ).toThrow(SvgError);
  });

  it("refuses a DOCTYPE with entities (billion laughs)", () => {
    const laughs = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;"><!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">]><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title>&lol3;</title>${GOOD}</svg>`;
    expect(() => sanitizeSvg(Buffer.from(laughs))).toThrow(SvgError);
  });

  it("refuses an external DTD / XXE entity", () => {
    const xxe = `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title>&x;</title>${GOOD}</svg>`;
    expect(() => sanitizeSvg(Buffer.from(xxe))).toThrow(SvgError);
  });

  it("refuses CDATA", () => {
    expect(() => sanitizeSvg(wrap(`<![CDATA[<script>alert(1)</script>]]>${GOOD}`))).toThrow(
      SvgError,
    );
  });

  it("refuses huge dimensions", () => {
    expect(() => sanitizeSvg(wrap(GOOD, 'width="999999999" height="999999999"'))).toThrow(SvgError);
    expect(() => sanitizeSvg(wrap(GOOD, 'viewBox="0 0 1e12 1e12"'))).toThrow(SvgError);
  });

  it("refuses an extreme aspect ratio, a missing size, no shapes, non-SVG and bad encodings", () => {
    expect(() => sanitizeSvg(wrap(GOOD, 'viewBox="0 0 10000 10"'))).toThrow(SvgError);
    expect(() => sanitizeSvg(wrap(GOOD, ""))).toThrow(SvgError);
    expect(() => sanitizeSvg(wrap("<title>nothing</title>"))).toThrow(SvgError);
    expect(() => sanitizeSvg(Buffer.from("<html><svg viewBox='0 0 1 1'></svg></html>"))).toThrow(
      SvgError,
    );
    expect(() => sanitizeSvg(Buffer.from([0x3c, 0x73, 0x76, 0x67, 0, 0xff]))).toThrow(SvgError);
  });

  it("refuses nested svg, too many use elements and too many elements", () => {
    expect(() => sanitizeSvg(wrap(`<svg>${GOOD}</svg>`))).toThrow(SvgError);
    expect(() =>
      sanitizeSvg(wrap(`<path id="a" d="M0 0L1 1"/>${'<use href="#a"/>'.repeat(30)}`)),
    ).toThrow(SvgError);
    expect(() => sanitizeSvg(wrap('<rect width="1" height="1"/>'.repeat(3100)))).toThrow(SvgError);
  });

  it("drops path data with anything but path commands", () => {
    expect(clean(wrap(`<path d="M0 0 L10 10 url(http://x)"/>${GOOD}`))).not.toContain("url(");
  });
});

describe("processBrandImage", () => {
  const ORANGE_SVG = wrap('<circle cx="25" cy="25" r="20" fill="#e07a1f"/>', 'viewBox="0 0 50 50"');

  it("rasterises a clean SVG to a PNG of at most 1024 px", async () => {
    const out = await processBrandImage(ORANGE_SVG, "light");
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe("png");
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBe(1024);
    const { data } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    // Centre pixel is the orange circle, corner is transparent.
    const centre = (512 * 1024 + 512) * 4;
    expect([data[centre], data[centre + 1], data[centre + 2], data[centre + 3]]).toEqual([
      224, 122, 31, 255,
    ]);
    expect(data[3]).toBe(0);
  });

  it("makes a 64 px square PNG for the favicon", async () => {
    const out = await processBrandImage(wrap(GOOD), "favicon");
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height]).toEqual([64, 64]);
  });

  it("does not fetch an external image while rendering", async () => {
    const out = await processBrandImage(
      wrap(
        `<image href="file:///etc/hosts" width="50" height="50"/><image href="http://127.0.0.1:9/x.png" width="50" height="50"/>${GOOD}`,
      ),
      "light",
    );
    expect((await sharp(out).metadata()).format).toBe("png");
  });

  it("strips metadata from raster images and limits their size", async () => {
    const big = await sharp({
      create: { width: 3000, height: 1500, channels: 3, background: "#336699" },
    })
      .jpeg()
      .withExif({ IFD0: { Copyright: "Secret Photographer", Make: "SecretCam" } })
      .toBuffer();
    const out = await processBrandImage(big, "light");
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height]).toEqual([1024, 512]);
    expect(meta.exif).toBeUndefined();
    expect(out.includes(Buffer.from("SecretCam"))).toBe(false);
  });

  it("refuses unsupported and unreadable files", async () => {
    await expect(processBrandImage(Buffer.from("GIF89a....."), "light")).rejects.toMatchObject({
      code: "unsupported_type",
    });
    await expect(processBrandImage(Buffer.from("just text"), "light")).rejects.toMatchObject({
      code: "unsupported_type",
    });
    const truncated = (
      await sharp({ create: { width: 64, height: 64, channels: 3, background: "#fff" } })
        .png()
        .toBuffer()
    ).subarray(0, 40);
    await expect(processBrandImage(truncated, "light")).rejects.toMatchObject({
      code: "invalid_image",
    });
  });

  it("refuses an image over the pixel limit", async () => {
    const wide = await sharp({
      create: { width: 6000, height: 6000, channels: 3, background: "#fff" },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    await expect(processBrandImage(wide, "light")).rejects.toMatchObject({ code: "invalid_image" });
  });
});
