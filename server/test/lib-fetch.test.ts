import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  blockedReason,
  FetchError,
  type FetchErrorCode,
  fetchPublicUrl,
  nodeRequest,
  type RawRequest,
  type RawResponse,
  type Resolver,
} from "../src/lib/fetch.js";

const PUBLIC = "93.184.216.34";

function body(text: string | Uint8Array): AsyncIterable<Uint8Array> {
  const bytes = typeof text === "string" ? new TextEncoder().encode(text) : text;
  return (async function* () {
    // Two chunks to exercise streaming.
    const mid = Math.floor(bytes.length / 2);
    yield bytes.slice(0, mid);
    yield bytes.slice(mid);
  })();
}

function reply(
  status: number,
  headers: Record<string, string>,
  text: string | Uint8Array = "",
): RawResponse {
  return { status, headers, body: body(text), destroy() {} };
}

const html = (text: string) => reply(200, { "content-type": "text/html; charset=utf-8" }, text);

/** Resolver backed by a table. Unknown names fail. */
function table(map: Record<string, string[]>): Resolver {
  return async (host) => {
    const list = map[host];
    if (!list) throw new Error("ENOTFOUND");
    return list.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  };
}

async function code(p: Promise<unknown>): Promise<FetchErrorCode> {
  try {
    await p;
  } catch (e) {
    if (e instanceof FetchError) return e.code;
    throw e;
  }
  throw new Error("expected a FetchError");
}

describe("blockedReason", () => {
  const blocked = [
    "127.0.0.1",
    "127.1.2.3",
    "10.0.0.5",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "169.254.1.1",
    "100.64.0.1",
    "100.127.255.254",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::",
    "fe80::1",
    "fc00::1",
    "fd00:ec2::254",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "::ffff:169.254.169.254",
    "::ffff:7f00:1",
    "64:ff9b::7f00:1",
    "2002:7f00:1::",
    "100.100.100.200",
    "::7f00:1",
    "::a00:1",
    "fd00::1",
    "198.18.0.1",
    "240.0.0.1",
  ];
  for (const a of blocked) {
    it(`blocks ${a}`, () => {
      expect(blockedReason(a)).not.toBeNull();
    });
  }
  for (const a of [
    "93.184.216.34",
    "8.8.8.8",
    "1.1.1.1",
    "2606:4700:4700::1111",
    "::ffff:8.8.8.8",
  ]) {
    it(`allows ${a}`, () => {
      expect(blockedReason(a)).toBeNull();
    });
  }
  it("blocks things that are not addresses", () => {
    expect(blockedReason("example.com")).not.toBeNull();
  });
});

describe("fetchPublicUrl address checks", () => {
  const calls: RawRequest[] = [];
  const request = async (r: RawRequest) => {
    calls.push(r);
    return html("<p>ok</p>");
  };

  it("fetches a public page and connects to the checked address", async () => {
    calls.length = 0;
    const res = await fetchPublicUrl("https://example.com/a?b=1", {
      resolver: table({ "example.com": [PUBLIC] }),
      request,
    });
    expect(res).toEqual({
      url: "https://example.com/a?b=1",
      status: 200,
      contentType: "text/html; charset=utf-8",
      headers: { "content-type": "text/html; charset=utf-8" },
      text: "<p>ok</p>",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.address).toEqual({ address: PUBLIC, family: 4 });
    expect(calls[0]?.headers["user-agent"]).not.toMatch(/node|undici/i);
  });

  it("resolves the name exactly once per hop", async () => {
    let n = 0;
    const resolver: Resolver = async () => {
      n += 1;
      return [{ address: PUBLIC, family: 4 }];
    };
    await fetchPublicUrl("https://example.com/", { resolver, request });
    expect(n).toBe(1);
  });

  const literals = [
    "http://127.0.0.1/",
    "http://127.0.0.1:8080/x",
    "http://[::1]/",
    "http://10.1.2.3/",
    "http://192.168.0.10/",
    "http://169.254.169.254/latest/meta-data/",
    "http://[fd00:ec2::254]/",
    "http://100.64.0.1/",
    "http://0.0.0.0/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:7f00:1]/",
    "http://[::7f00:1]/",
    "http://[64:ff9b::7f00:1]/",
    "http://[::]/",
    "http://0.0.0.0/",
    "http://169.254.169.254/",
    "http://[fd00::1]/",
    "http://[fe80::1]/",
    "http://100.64.0.1/",
    "http://198.18.0.1/",
    "http://240.0.0.1/",
    "http://2130706433/",
    "http://0x7f.0.0.1/",
    "http://0177.0.0.1/",
    "http://127.1/",
    "http://224.0.0.1/",
  ];
  for (const u of literals) {
    it(`refuses ${u}`, async () => {
      const c = await code(fetchPublicUrl(u, { resolver: table({}), request }));
      expect(c).toBe("blocked_address");
    });
  }

  it("refuses names that resolve to private addresses", async () => {
    const resolver = table({
      "internal.example": ["10.0.0.5"],
      "loop.example": ["127.0.0.1"],
      "v6.example": ["::1"],
      "mapped.example": ["::ffff:192.168.1.1"],
      "meta.example": ["169.254.169.254"],
    });
    for (const host of ["internal", "loop", "v6", "mapped", "meta"]) {
      expect(await code(fetchPublicUrl(`http://${host}.example/`, { resolver, request }))).toBe(
        "blocked_address",
      );
    }
  });

  it("refuses when any returned address is private (mixed answer)", async () => {
    const resolver = table({ "mix.example": [PUBLIC, "10.0.0.1"] });
    expect(await code(fetchPublicUrl("http://mix.example/", { resolver, request }))).toBe(
      "blocked_address",
    );
  });

  it("refuses a mixed answer with the private address first", async () => {
    const resolver = table({ "mix2.example": ["::7f00:1", PUBLIC] });
    expect(await code(fetchPublicUrl("http://mix2.example/", { resolver, request }))).toBe(
      "blocked_address",
    );
  });

  it("refuses local host names without resolving them", async () => {
    let resolved = false;
    const resolver: Resolver = async () => {
      resolved = true;
      return [{ address: PUBLIC, family: 4 }];
    };
    for (const u of [
      "http://localhost/",
      "http://LOCALHOST./",
      "http://foo.localhost/",
      "http://metadata.google.internal/",
      "http://printer.local/",
    ]) {
      expect(await code(fetchPublicUrl(u, { resolver, request }))).toBe("blocked_host");
    }
    expect(resolved).toBe(false);
  });

  it("refuses other schemes, credentials and bad URLs", async () => {
    const opts = { resolver: table({ "example.com": [PUBLIC] }), request };
    expect(await code(fetchPublicUrl("file:///etc/passwd", opts))).toBe("scheme_not_allowed");
    expect(await code(fetchPublicUrl("ftp://example.com/", opts))).toBe("scheme_not_allowed");
    expect(await code(fetchPublicUrl("gopher://example.com/", opts))).toBe("scheme_not_allowed");
    expect(await code(fetchPublicUrl("http://user:pw@example.com/", opts))).toBe("invalid_url");
    expect(await code(fetchPublicUrl("not a url", opts))).toBe("invalid_url");
  });

  it("reports DNS failure", async () => {
    expect(
      await code(fetchPublicUrl("http://nope.example/", { resolver: table({}), request })),
    ).toBe("dns_failed");
    const empty: Resolver = async () => [];
    expect(await code(fetchPublicUrl("http://nope.example/", { resolver: empty, request }))).toBe(
      "dns_failed",
    );
  });
});

describe("fetchPublicUrl redirects", () => {
  it("follows a redirect and re-checks the new host", async () => {
    const resolver = table({ "a.example": [PUBLIC], "b.example": ["8.8.8.8"] });
    const seen: string[] = [];
    const request = async (r: RawRequest) => {
      seen.push(`${r.url.host}@${r.address.address}`);
      return r.url.host === "a.example"
        ? reply(301, { location: "https://b.example/final" })
        : html("done");
    };
    const res = await fetchPublicUrl("http://a.example/start", { resolver, request });
    expect(res.url).toBe("https://b.example/final");
    expect(res.text).toBe("done");
    expect(seen).toEqual([`a.example@${PUBLIC}`, "b.example@8.8.8.8"]);
  });

  it("refuses a redirect to a private literal address", async () => {
    const resolver = table({ "a.example": [PUBLIC] });
    const request = async () => reply(302, { location: "http://169.254.169.254/latest/" });
    expect(await code(fetchPublicUrl("http://a.example/", { resolver, request }))).toBe(
      "blocked_address",
    );
  });

  it("refuses a redirect to a name that resolves to a private address", async () => {
    const resolver = table({ "a.example": [PUBLIC], "evil.example": ["192.168.0.1"] });
    const request = async () => reply(307, { location: "http://evil.example/" });
    expect(await code(fetchPublicUrl("http://a.example/", { resolver, request }))).toBe(
      "blocked_address",
    );
  });

  it("refuses a redirect to localhost and to another scheme", async () => {
    const resolver = table({ "a.example": [PUBLIC] });
    const toLocal = async () => reply(302, { location: "http://localhost:3000/" });
    expect(await code(fetchPublicUrl("http://a.example/", { resolver, request: toLocal }))).toBe(
      "blocked_host",
    );
    const toFile = async () => reply(302, { location: "file:///etc/passwd" });
    expect(await code(fetchPublicUrl("http://a.example/", { resolver, request: toFile }))).toBe(
      "bad_redirect",
    );
  });

  it("allows three redirects and refuses the fourth", async () => {
    const resolver = table({ "a.example": [PUBLIC] });
    let hops = 0;
    const make = (limit: number) => async () => {
      hops += 1;
      return hops <= limit ? reply(302, { location: `/n${hops}` }) : html("end");
    };
    hops = 0;
    expect((await fetchPublicUrl("http://a.example/", { resolver, request: make(3) })).text).toBe(
      "end",
    );
    hops = 0;
    expect(await code(fetchPublicUrl("http://a.example/", { resolver, request: make(4) }))).toBe(
      "too_many_redirects",
    );
  });
});

describe("fetchPublicUrl response checks", () => {
  const resolver = table({ "example.com": [PUBLIC] });

  it("refuses non-text content types, including a missing one", async () => {
    for (const type of ["image/png", "application/pdf", "application/octet-stream", ""]) {
      const request = async () => reply(200, type ? { "content-type": type } : {}, "x");
      expect(await code(fetchPublicUrl("http://example.com/", { resolver, request }))).toBe(
        "unsupported_content_type",
      );
    }
  });

  it("accepts the types in the accept list", async () => {
    const request = async () => reply(200, { "content-type": "application/json" }, "{}");
    expect(await code(fetchPublicUrl("http://example.com/", { resolver, request }))).toBe(
      "unsupported_content_type",
    );
    const res = await fetchPublicUrl("http://example.com/", {
      resolver,
      request,
      accept: ["application/json"],
    });
    expect(res.text).toBe("{}");
  });

  it("enforces the byte cap while streaming and from content-length", async () => {
    const big = "a".repeat(1000);
    const request = async () => html(big);
    expect(
      await code(fetchPublicUrl("http://example.com/", { resolver, request, maxBytes: 500 })),
    ).toBe("too_large");
    const declared = async () =>
      reply(200, { "content-type": "text/plain", "content-length": "99999999" }, "x");
    expect(await code(fetchPublicUrl("http://example.com/", { resolver, request: declared }))).toBe(
      "too_large",
    );
    const ok = await fetchPublicUrl("http://example.com/", { resolver, request, maxBytes: 1000 });
    expect(ok.text).toHaveLength(1000);
  });

  it("refuses compressed bodies", async () => {
    const request = async () =>
      reply(200, { "content-type": "text/html", "content-encoding": "gzip" }, "x");
    expect(await code(fetchPublicUrl("http://example.com/", { resolver, request }))).toBe(
      "unsupported_encoding",
    );
  });

  it("decodes the declared charset", async () => {
    const bytes = new Uint8Array([0x63, 0x61, 0x66, 0xe9]);
    const request = async () =>
      reply(200, { "content-type": "text/html; charset=iso-8859-1" }, bytes);
    expect((await fetchPublicUrl("http://example.com/", { resolver, request })).text).toBe("café");
  });

  it("returns non-2xx statuses to the caller", async () => {
    const request = async () => reply(404, { "content-type": "text/html" }, "gone");
    const res = await fetchPublicUrl("http://example.com/", { resolver, request });
    expect(res.status).toBe(404);
  });

  it("times out", async () => {
    const request = () => new Promise<RawResponse>(() => {});
    expect(
      await code(fetchPublicUrl("http://example.com/", { resolver, request, timeoutMs: 50 })),
    ).toBe("timeout");
  });

  it("wraps network failures without leaking details", async () => {
    const request = async () => {
      throw new Error("connect ECONNREFUSED 10.0.0.1:80 secret");
    };
    try {
      await fetchPublicUrl("http://example.com/", { resolver, request });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(FetchError);
      expect((e as FetchError).code).toBe("network_error");
      expect((e as FetchError).message).not.toMatch(/secret|10\.0/);
    }
  });
});

describe("nodeRequest", () => {
  let server: http.Server;
  let port = 0;
  let seenHost = "";
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      seenHost = req.headers.host ?? "";
      res.setHeader("content-type", "text/plain");
      res.end("hello");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise((r) => server.close(r));
  });

  it("connects to the given address, not to what the name would resolve to", async () => {
    const res = await nodeRequest({
      url: new URL(`http://pinned.invalid:${port}/path`),
      address: { address: "127.0.0.1", family: 4 },
      headers: { host: `pinned.invalid:${port}` },
      signal: AbortSignal.timeout(5000),
    });
    const chunks: Buffer[] = [];
    for await (const c of res.body) chunks.push(Buffer.from(c));
    expect(res.status).toBe(200);
    expect(Buffer.concat(chunks).toString()).toBe("hello");
    expect(seenHost).toBe(`pinned.invalid:${port}`);
  });
});
