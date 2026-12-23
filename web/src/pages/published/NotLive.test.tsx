import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NotLive } from "./NotLive.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
let host: HTMLDivElement;

async function render(respond: () => Response) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => respond()),
  );
  host = document.createElement("div");
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root?.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <NotLive lang="en" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await act(() => new Promise((r) => setTimeout(r, 20)));
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const item = (n: number) => ({
  id: `id-${n}`,
  title: `Article ${n}`,
  pushed_at: new Date().toISOString(),
  url: n === 1 ? null : `https://example.test/edit/${n}`,
  state: "not_published",
});

afterEach(() => {
  act(() => root?.unmount());
  vi.unstubAllGlobals();
});

describe("NotLive", () => {
  it("renders nothing when there are none", async () => {
    await render(() => json({ articles: [] }));
    expect(host.innerHTML).toBe("");
  });

  it("links to the draft and WordPress, and can show every article", async () => {
    await render(() => json({ articles: [1, 2, 3, 4, 5, 6, 7].map(item) }));
    expect(host.querySelectorAll("li")).toHaveLength(5);
    expect(host.querySelector('a[href="/drafts/id-1"]')?.textContent).toBe("Article 1");
    expect(host.querySelectorAll('a[target="_blank"]')).toHaveLength(4);
    const more = host.querySelector("button");
    expect(more?.textContent).toBe("Show all 7");
    await act(async () => more?.click());
    expect(host.querySelectorAll("li")).toHaveLength(7);
  });

  it("shows an error with a retry", async () => {
    await render(() => json({ error: "nope" }, 400));
    expect(host.textContent).toContain("Could not load");
    expect(host.querySelector("button")).not.toBeNull();
  });
});
