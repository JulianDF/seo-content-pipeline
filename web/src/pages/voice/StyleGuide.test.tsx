import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../ui/Toast.js";
import StyleGuidePage from "./index.js";

const user = vi.hoisted(() => ({ role: "admin" }));
vi.mock("../../auth/auth.js", () => ({ useCurrentUser: () => user }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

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

function unmount() {
  act(() => root?.unmount());
  root = undefined;
  host.remove();
}

afterEach(() => {
  unmount();
  vi.unstubAllGlobals();
});

const profile = {
  site_name: "Brew Notes",
  site_url: "",
  language: "en",
  audience: "Home brewers",
  topics_to_cover: [],
  topics_to_avoid: [],
  seed_topics: ["grinders"],
  voice_notes: "Plain words.",
  image_style: "",
  label_generated_images: false,
  cta: null,
  seo_plugin: "none",
  outline_review: false,
};

const proposal = {
  id: "p1",
  action: "add",
  note_id: null,
  before: null,
  after: "Short sentences.",
  rationale: "",
  evidence: {},
  status: "pending",
  decision_reason: null,
  created_at: "2026-01-01T00:00:00.000Z",
  decided_at: null,
};

const reply = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 30)));

async function render(opts: { role?: string; path?: string; proposals?: unknown[] } = {}) {
  user.role = opts.role ?? "admin";
  const asked: string[] = [];
  const puts: unknown[] = [];
  // The stored profile. A test can change it, as another page would.
  const stored = { ...profile };
  vi.stubGlobal("CSS", { supports: () => false });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      asked.push(path);
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        puts.push(body);
        return reply({ profile: body, direction: "ltr" });
      }
      const bodies: Record<string, unknown> = {
        "/api/style-guide": { notes: [], pending_proposals: 0, prompt_text: "" },
        "/api/style-guide/proposals": { proposals: opts.proposals ?? [] },
        "/api/site/profile": { profile: stored, direction: "ltr" },
        "/api/voice": { profile: null },
        "/api/voice/references": { references: [] },
        "/api/site/setup-status": { steps: [], text_model_usable: true },
      };
      return reply(bodies[path] ?? {});
    }),
  );
  const router = createMemoryRouter(
    [
      { path: "/style-guide", element: <StyleGuidePage /> },
      { path: "/other", element: <p>other</p> },
    ],
    { initialEntries: [opts.path ?? "/style-guide"] },
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root?.render(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </QueryClientProvider>,
    );
  });
  await settle();
  return { router, asked, puts, stored };
}

const tab = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((x) =>
    x.textContent?.startsWith(name),
  );
/** Radix tabs choose on mouse down. */
async function press(el: HTMLElement | undefined) {
  await act(async () => {
    el?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
  });
  await settle();
}
async function type(value: string) {
  await vi.waitFor(() => expect(visibleBox()).not.toBeNull());
  const box = visibleBox();
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    set?.call(box, value);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const visibleBox = () =>
  host.querySelector('[role="tabpanel"]:not([hidden]) textarea') as HTMLTextAreaElement;

describe("StyleGuidePage", () => {
  it("opens on Voice when nothing waits", async () => {
    await render();
    expect(tab("Voice")?.getAttribute("aria-selected")).toBe("true");
    expect(host.querySelectorAll('[role="tabpanel"]:not([hidden])')).toHaveLength(1);
    expect(host.textContent).not.toContain("Proposed changes");
  });

  it("opens on Notes with a count when proposals wait, unless the address names a tab", async () => {
    await render({ proposals: [proposal] });
    expect(tab("Notes")?.getAttribute("aria-selected")).toBe("true");
    expect(tab("Notes")?.textContent).toBe("Notes1");
    unmount();
    await render({ proposals: [proposal], path: "/style-guide?tab=examples" });
    expect(tab("Examples")?.getAttribute("aria-selected")).toBe("true");
  });

  it("keeps typed text across tabs and warns before leaving", async () => {
    const { router } = await render({ path: "/style-guide?tab=notes" });
    await type("No jargon.");
    await press(tab("Voice"));
    expect(router.state.location.search).toBe("?tab=voice");
    expect(host.querySelector("dialog[open]")).toBeNull();
    await press(tab("Notes"));
    expect(visibleBox().value).toBe("No jargon.");
    await act(async () => {
      await router.navigate("/other");
    });
    expect(router.state.location.pathname).toBe("/style-guide");
    expect(host.querySelector("dialog[open]")).not.toBeNull();
  });

  it("saves voice notes onto a freshly read profile", async () => {
    const { puts, stored } = await render();
    await type("Warm and direct.");
    stored.seed_topics = ["kettles"];
    const save = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Save voice notes",
    );
    await act(async () => save?.click());
    await settle();
    expect(puts).toEqual([
      { ...profile, seed_topics: ["kettles"], voice_notes: "Warm and direct." },
    ]);
  });

  it("gives editors no controls and no admin-only requests", async () => {
    const { asked } = await render({ role: "editor", path: "/style-guide?tab=guidelines" });
    expect(tab("Editorial guidelines")).toBeUndefined();
    expect(tab("Voice")?.getAttribute("aria-selected")).toBe("true");
    expect(asked.filter((p) => p.startsWith("/api/settings/"))).toEqual([]);
    expect(host.textContent).not.toContain("Save voice notes");
    expect(host.textContent).not.toContain("Posts from your site");
    expect(visibleBox().readOnly).toBe(true);
  });
});
