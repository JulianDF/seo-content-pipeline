import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../ui/Toast.js";
import { NewArticleDialog } from "./NewArticleDialog.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("../../auth/auth.js", () => ({ useCurrentUser: () => ({ role: "editor" }) }));
vi.mock("../../hooks/useSiteLanguage.js", () => ({ useSiteLanguage: () => "en" }));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

let root: Root | undefined;
let host: HTMLDivElement;
const posted: { url: string; body: Record<string, unknown> }[] = [];

async function render(from: "ideas" | "drafts", usable = true) {
  posted.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        });
      if (init?.method === "POST") {
        posted.push({ url: String(url), body: JSON.parse(String(init.body)) });
        return json({ error: "nope" }, 400);
      }
      return json({ text_model_usable: usable });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root?.render(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <MemoryRouter>
            <NewArticleDialog open from={from} onClose={() => {}} />
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );
  });
  await act(() => new Promise((r) => setTimeout(r, 20)));
}

const button = (name: string) => {
  const found = [...host.querySelectorAll("button")].find((b) => b.textContent === name);
  if (!found) throw new Error(`no button ${name}`);
  return found;
};

async function enterTitle() {
  const input = host.querySelector("input") as HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    set?.call(input, "Growing basil");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** What Enter does: the form is submitted by its one submit button. */
async function enter() {
  await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')?.click());
}

afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("NewArticleDialog", () => {
  it("saves an idea on Enter when opened from Ideas", async () => {
    await render("ideas");
    expect(button("Save as idea").type).toBe("submit");
    await enterTitle();
    await enter();
    expect(posted).toEqual([{ url: "/api/ideas", body: { title: "Growing basil" } }]);
  });

  it("writes on Enter when opened from Drafts", async () => {
    await render("drafts");
    expect(button("Write now").type).toBe("submit");
    await enterTitle();
    await enter();
    expect(posted).toEqual([{ url: "/api/articles", body: { title: "Growing basil" } }]);
  });

  it("disables writing without a model and still saves the idea", async () => {
    await render("drafts", false);
    expect(button("Write now").disabled).toBe(true);
    expect(host.textContent).toContain("Ask an admin");
    await enterTitle();
    await enter();
    expect(posted.map((p) => p.url)).toEqual(["/api/ideas"]);
  });
});
