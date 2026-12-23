import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ApiError, api, setUnauthenticatedHandler } from "./client.js";

type Call = { url: string; init: RequestInit };
let calls: Call[];
let respond: () => Response;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  calls = [];
  respond = () => json(200, {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return respond();
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  setUnauthenticatedHandler(undefined);
});

const headersOf = (c: Call) => c.init.headers as Record<string, string>;

describe("request bodies", () => {
  it("sends a JSON body on a body-less POST, PUT, PATCH and DELETE (the CSRF check needs it)", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
      await api.send(method, "/api/x");
    }
    expect(calls.map((c) => c.init.method)).toEqual(["POST", "PUT", "PATCH", "DELETE"]);
    for (const c of calls) {
      expect(c.init.body).toBe("{}");
      expect(headersOf(c)["Content-Type"]).toBe("application/json");
    }
    await api.post("/api/x", undefined, z.object({}));
    expect(calls.at(-1)?.init.body).toBe("{}");
  });

  it("sends no body and no content type on GET", async () => {
    await api.get("/api/x", z.object({}), { query: { a: 1, b: "", c: undefined } });
    const c = calls[0] as Call;
    expect(c.url).toBe("/api/x?a=1");
    expect(c.init.body).toBeUndefined();
    expect(headersOf(c)["Content-Type"]).toBeUndefined();
  });

  it("leaves FormData as it is, with the fields before the file and no content type", async () => {
    await api.upload("/api/x", new Blob(["abc"]), z.object({}), {
      fields: { name: "n", kind: "k" },
      fileName: "a.txt",
    });
    const c = calls[0] as Call;
    expect(c.init.body).toBeInstanceOf(FormData);
    expect(headersOf(c)["Content-Type"]).toBeUndefined();
    expect([...(c.init.body as FormData).keys()]).toEqual(["name", "kind", "file"]);
  });
});

describe("errors", () => {
  it("keeps the code, the message, the whole body and the named fields", async () => {
    respond = () =>
      json(400, {
        error: "invalid_request",
        message: "Nope.",
        rule_keys: ["a"],
        issues: [{ path: "site_url", message: "Invalid URL" }, { nonsense: true }],
      });
    const err = await api.send("PUT", "/api/x", {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    const e = err as ApiError;
    expect(e).toMatchObject({ status: 400, code: "invalid_request", serverMessage: "Nope." });
    expect(e.body.rule_keys).toEqual(["a"]);
    expect(e.issues).toEqual([{ path: "site_url", message: "Invalid URL" }]);
  });

  it("falls back to http_<status> for a body that is not JSON", async () => {
    respond = () => new Response("<html>", { status: 502 });
    const err = (await api.send("POST", "/api/x").catch((e: unknown) => e)) as ApiError;
    expect(err).toMatchObject({ status: 502, code: "http_502" });
    expect(err.body).toEqual({});
    expect(err.issues).toEqual([]);
  });

  it("reports a network failure as status 0", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("failed");
      }),
    );
    const err = (await api.send("POST", "/api/x").catch((e: unknown) => e)) as ApiError;
    expect(err).toMatchObject({ status: 0, code: "network_error" });
  });
});

describe("401", () => {
  it("runs the sign-in redirect handler, except for the login call itself", async () => {
    const handler = vi.fn();
    setUnauthenticatedHandler(handler);
    respond = () => json(401, { error: "unauthorized" });
    await api.get("/api/ideas", z.object({})).catch(() => undefined);
    expect(handler).toHaveBeenCalledTimes(1);
    await api.post("/api/auth/login", {}, z.object({})).catch(() => undefined);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
