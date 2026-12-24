import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EditorView } from "@tiptap/pm/view";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { qk } from "../../api/keys.js";
import { createQueryClient } from "../../api/queryClient.js";
import { RequireAuth } from "../../auth/auth.js";
import { ToastProvider } from "../../ui/Toast.js";
import { TooltipProvider } from "../../ui/Tooltip.js";
import DraftsPage from "../drafts/index.js";
import DraftPage from "./index.js";

/* The real draft page over a fake server, for the ways in which edits could get lost. */

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const views = vi.hoisted((): EditorView[] => []);
vi.mock("@tiptap/pm/view", async (original) => {
  const m = await original<typeof import("@tiptap/pm/view")>();
  class RecordedView extends m.EditorView {
    constructor(...args: ConstructorParameters<typeof m.EditorView>) {
      super(...args);
      views.push(this);
    }
  }
  return { ...m, EditorView: RecordedView };
});

type Stored = {
  id: string;
  html: string;
  title: string;
  meta_description: string;
  tags: string[];
  status: string;
  revision: number;
  edited: boolean;
};
type Sent = { method: string; url: string; body: Record<string, unknown> };
type Job = { id: string; status: string; error: { code: string; message: string } | null };

const db = new Map<string, Stored>();
const sent: Sent[] = [];
let push: Job | null = null;
/** The article names the push as its newest job. Off for a push the page has not heard of. */
let pushIsNamed = true;
/** Answers GET /api/articles/:id with this status instead of the article. */
let failLoad: number | null = null;
/** Holds PUT requests until it resolves. */
let putGate: Promise<void> | null = null;
let release = () => {};

const T0 = "2026-12-01T00:00:00Z";

function add(id: string, more: Partial<Stored> = {}): Stored {
  const a: Stored = {
    id,
    html: `<p>Text of ${id}.</p>`,
    title: `Title of ${id}`,
    meta_description: "",
    tags: [],
    status: "review",
    revision: 1,
    edited: false,
    ...more,
  };
  db.set(id, a);
  return a;
}

const jobView = (j: Job, type = "wordpress.push") => ({
  id: j.id,
  type,
  status: j.status,
  steps: [],
  current_step: null,
  attempts: 1,
  max_attempts: 3,
  error: j.error,
  cancel_requested: false,
  subject_type: "article",
  subject_id: "a",
  created_at: T0,
  started_at: null,
  finished_at: j.status === "running" ? null : T0,
  run_after: T0,
});

const none = { total: 0, links: [] };
const MEASURED = {
  ...{ revision: 1, version_id: "v", computed_at: T0, language: "en", words: 3, slug: "s" },
  ...{ target_words: null, requested_words: null, title_chars: 1, meta_title_chars: 0 },
  ...{ meta_description_chars: 0, excerpt_chars: 0, slug_words: 1, headings: [], h1_in_body: 0 },
  ...{ paragraphs: 1, longest_paragraph_words: 3, keyword: null, internal_links: none },
  ...{ external_links: { ...none, by_host: [] }, requested_links: [], unverified_links: [] },
  ...{ planned_headings_missing: [], images: { total: 0, missing_alt: [] } },
};
let measured: typeof MEASURED | null = null;

const detail = (a: Stored) => ({
  article: {
    id: a.id,
    title: a.title,
    slug: "s",
    status: a.status,
    kind: "new",
    idea_id: null,
    refresh_post_id: null,
    target_keyword: "",
    excerpt: "",
    meta_title: "",
    meta_description: a.meta_description,
    attributes: {},
    wp_post_id: null,
    wp_url: null,
    wp_edit_url: null,
    pushed_at: a.status === "pushed" ? T0 : null,
    created_at: T0,
    updated_at: T0,
    revision: a.revision,
    language: "en",
    direction: "ltr",
    tags: a.tags,
  },
  current_version: { id: "v", number: 1, html: a.html, source: "ai_write", created_at: T0 },
  sections: [],
  plan: null,
  editorial_report: null,
  measurements: measured,
  comments: [],
  suggestions: [],
  images: { featured: null, inline: [] },
  latest_job: push && pushIsNamed ? { ...jobView(push), error: push.error?.message ?? null } : null,
});

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function server(input: string, init?: RequestInit): Promise<Response> {
  const url = String(input).split("?")[0] ?? "";
  const method = init?.method ?? "GET";
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
  if (method !== "GET") sent.push({ method, url, body });
  if (url === "/api/auth/me")
    return answer({
      user: { id: "00000000-0000-4000-8000-000000000001", username: "a", role: "admin" },
    });
  if (url === "/api/wordpress/connection")
    return answer({
      connection: {
        base_url: "http://wp.test",
        status: "ok",
        site_name: "x",
        seo_plugins: null,
      },
    });
  if (url === "/api/jobs") return answer({ jobs: push ? [jobView(push)] : [] });
  if (url === "/api/jobs/push1" && push) return answer(jobView(push));
  if (url === "/api/articles")
    return answer({
      articles: [...db.values()].map((a) => ({
        id: a.id,
        title: a.title,
        status: a.status,
        target_keyword: "",
        kind: "new",
        word_count: 3,
        editor_verdict: null,
        open_comments: 0,
        pending_suggestions: 0,
        updated_at: T0,
        latest_job: null,
      })),
      total: db.size,
      page: 1,
      page_size: 25,
    });
  const [, id = "", action = ""] = /^\/api\/articles\/(\w+)(?:\/([\w-]+))?$/.exec(url) ?? [];
  const a = db.get(id);
  if (!a) return answer({ error: "not_found" }, 404);
  if (method === "GET" && action === "") {
    if (failLoad !== null) return answer({ error: "nope" }, failLoad);
    return answer(detail(a));
  }
  if (action === "before-push")
    return answer({
      images_without_alt: { featured: false, sections: 0, text: 0 },
      refresh: false,
      live_post: null,
    });
  if (action === "push") {
    push = { id: "push1", status: "running", error: null };
    return answer({ job_id: "push1" }, 202);
  }
  if (action === "retry") {
    if (a.edited && body.replace_edits !== true) return answer({ error: "has_edits" }, 409);
    a.status = "queued";
    return answer({ job_id: "w1" }, 202);
  }
  if (method === "PUT" || method === "PATCH") {
    if (putGate) await putGate;
    if (push?.status === "running") return answer({ error: "push_running" }, 409);
    if (body.base_revision !== a.revision) return answer({ error: "stale_version" }, 409);
    const { base_revision: _base, force_new_version: _force, ...fields } = body;
    Object.assign(a, fields);
    a.revision += 1;
    if (method === "PUT")
      return answer({
        current_version_id: "v",
        version_number: 1,
        created_version: false,
        revision: a.revision,
      });
    return answer({
      article: {
        ...detail(a).article,
        secondary_keywords: [],
        categories: [],
        target_word_count: null,
      },
      changed: Object.keys(fields),
      revision: a.revision,
    });
  }
  return answer({ error: "not_found" }, 404);
}

let root: Root | undefined;
let host: HTMLDivElement;
let client: QueryClient;
let router: ReturnType<typeof createMemoryRouter>;

const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
/** Longer than the autosave delay. */
const saved = () => wait(1500);

async function open(path: string) {
  router = createMemoryRouter(
    [
      {
        element: (
          <RequireAuth>
            <Outlet />
          </RequireAuth>
        ),
        children: [
          { path: "/", element: <p>home</p> },
          { path: "drafts", element: <DraftsPage /> },
          { path: "drafts/:id", element: <DraftPage /> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  client = createQueryClient();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <TooltipProvider>
            <RouterProvider router={router} />
          </TooltipProvider>
        </ToastProvider>
      </QueryClientProvider>,
    );
  });
  await wait(100);
}
async function go(path: string) {
  await act(() => router.navigate(path));
  await wait(100);
}

const editor = (): EditorView => {
  const v = views.at(-1);
  if (!v || v.isDestroyed) throw new Error("no editor is open");
  return v;
};
const editorText = () => editor().state.doc.textContent;
const type = (text: string) =>
  act(async () => {
    const v = editor();
    v.dispatch(v.state.tr.insertText(text, v.state.doc.content.size - 1));
  });
const findButton = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
async function press(name: string) {
  const b = findButton(name);
  if (!b) throw new Error(`no button ${name}`);
  await act(async () => b.click());
  await wait(50);
}
const puts = () => sent.filter((r) => r.method === "PUT");
const copies = () => Object.keys(localStorage).filter((k) => k.startsWith("scp.draft."));
function storeCopy(id: string, change: Record<string, unknown>) {
  localStorage.setItem(
    `scp.draft.${id}.1`,
    JSON.stringify({
      html: `<p>Text of ${id}.</p>`,
      title: `Title of ${id}`,
      meta_title: "",
      meta_description: "",
      slug: "s",
      excerpt: "",
      revision: 1,
      saved_at: "2026-12-22T00:00:00Z",
      ...change,
    }),
  );
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  Element.prototype.scrollIntoView = () => {};
  Range.prototype.getClientRects = () => document.createElement("p").getClientRects();
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  vi.stubGlobal("CSS", { supports: () => false, escape: (x: string) => x });
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: false,
    media,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn(server));
  localStorage.clear();
  sessionStorage.clear();
  db.clear();
  sent.length = 0;
  views.length = 0;
  push = null;
  pushIsNamed = true;
  failLoad = null;
  putGate = null;
});

afterEach(async () => {
  release();
  await act(async () => root?.unmount());
  await wait(50);
  host.remove();
  vi.useRealTimers();
});

describe("reopening a draft", () => {
  it("starts from the saved text, and the next save keeps the first edit", async () => {
    const a = add("a");
    await open("/drafts/a");
    await type(" First.");
    await saved();
    await go("/");
    await go("/drafts/a");
    expect(editorText()).toBe("Text of a. First.");
    await type(" Second.");
    await saved();
    expect(a.html.trim()).toBe("<p>Text of a. First. Second.</p>");
  });

  it("waits for a save that was still on its way when the person left", async () => {
    const a = add("a");
    putGate = new Promise((resolve) => {
      release = resolve;
    });
    await open("/drafts/a");
    await type(" First.");
    await saved();
    expect(puts()).toHaveLength(1);
    await go("/");
    // Any render while the save hangs brings up the question.
    await act(async () => void client.invalidateQueries({ queryKey: qk.articles.detail("a") }));
    await wait(50);
    await press("Leave page");
    await go("/drafts/a");
    expect(views.every((v) => v.isDestroyed)).toBe(true);
    await act(async () => release());
    await wait(200);
    expect(editorText()).toBe("Text of a. First.");
    expect(copies()).toEqual([]);
    await type(" Second.");
    await saved();
    expect(a.html.trim()).toBe("<p>Text of a. First. Second.</p>");
  });

  it("shows an error, not the cached text, when the article cannot be loaded", async () => {
    add("a");
    await open("/drafts/a");
    await go("/");
    failLoad = 403;
    await go("/drafts/a");
    expect(views.every((v) => v.isDestroyed)).toBe(true);
    expect(host.textContent).toContain("Could not load this draft");
    failLoad = null;
    await press("Retry");
    await wait(100);
    expect(editorText()).toBe("Text of a.");
  });
});

describe("a background load while someone types", () => {
  it("keeps the editor when it fails", async () => {
    add("a");
    await open("/drafts/a");
    await type(" Typing.");
    failLoad = 403;
    await act(() => client.invalidateQueries({ queryKey: qk.articles.detail("a") }));
    await wait(100);
    expect(editorText()).toBe("Text of a. Typing.");
  });

  it("keeps the text when the status goes from failed to review", async () => {
    const a = add("a", { status: "failed" });
    await open("/drafts/a");
    await type(" Typing.");
    a.status = "review";
    await act(() => client.invalidateQueries({ queryKey: qk.articles.detail("a") }));
    await wait(100);
    expect(editorText()).toBe("Text of a. Typing.");
    await saved();
    expect(a.html.trim()).toBe("<p>Text of a. Typing.</p>");
  });
});

describe("the local backup", () => {
  it("is not offered on another article", async () => {
    storeCopy("a", { html: "<p>Unsaved text of a.</p>" });
    add("a");
    const b = add("b");
    await open("/drafts/a");
    expect(findButton("Restore my changes")).toBeDefined();
    await go("/drafts/b");
    expect(editorText()).toBe("Text of b.");
    expect(findButton("Restore my changes")).toBeUndefined();
    await saved();
    expect(b).toMatchObject({ html: "<p>Text of b.</p>", title: "Title of b" });
  });

  it("is offered when only a detail differs, and says which", async () => {
    storeCopy("a", { meta_description: "Typed offline" });
    const a = add("a");
    await open("/drafts/a");
    expect(host.textContent).toContain("What differs: Meta description.");
    await press("Restore my changes");
    await saved();
    expect(a.meta_description).toBe("Typed offline");
    expect(copies()).toEqual([]);
  });

  it("stays until it is answered, also when this session writes and saves its own", async () => {
    storeCopy("a", { html: "<p>From yesterday.</p>" });
    add("a");
    await open("/drafts/a");
    await type(" New.");
    expect(copies()).toHaveLength(2);
    await saved();
    expect(copies()).toEqual(["scp.draft.a.1"]);
    expect(findButton("Restore my changes")).toBeDefined();
    await press("Discard");
    expect(copies()).toEqual([]);
  });
});

describe("a push to WordPress", () => {
  it("locks the article and shows the pushed state with the dialog closed", async () => {
    const a = add("a");
    await open("/drafts/a");
    await press("Push to WordPress as draft");
    await press("Close");
    expect(editor().editable).toBe(false);
    expect(host.querySelector("textarea")?.readOnly).toBe(true);
    expect(host.textContent).toContain("The article is read-only until the push ends");
    a.status = "pushed";
    if (push) push.status = "succeeded";
    await wait(2500);
    expect(host.textContent).toContain("Pushed to WordPress as a draft");
    expect(findButton("Push to WordPress as draft")).toBeUndefined();
    expect(editor().editable).toBe(false);
  });

  it("is noticed when the draft is opened again, and a failure unlocks and explains", async () => {
    add("a");
    push = { id: "push1", status: "running", error: null };
    await open("/drafts/a");
    expect(editor().editable).toBe(false);
    push.status = "failed";
    push.error = { code: "changed_since_push", message: "The article changed during the push." };
    await wait(2500);
    expect(editor().editable).toBe(true);
    expect(host.textContent).toContain("The push to WordPress did not finish");
    expect(host.textContent).toContain("The article changed during the push.");
    await act(async () => host.querySelector<HTMLElement>('[aria-label="Dismiss"]')?.click());
    expect(host.textContent).not.toContain("did not finish");
    await act(async () => root?.unmount());
    host.remove();
    await open("/drafts/a");
    expect(host.textContent).toContain("Text of a.");
    expect(host.textContent).not.toContain("did not finish");
  });

  it("started elsewhere: the refused edit is kept and saved after the push", async () => {
    const a = add("a");
    await open("/drafts/a");
    push = { id: "push1", status: "running", error: null };
    pushIsNamed = false;
    await type(" Mine.");
    await saved();
    expect(puts()).toHaveLength(1);
    expect(editor().editable).toBe(false);
    expect(copies()).toHaveLength(1);
    await wait(20_000);
    expect(puts()).toHaveLength(1);
    push.status = "failed";
    await wait(5000);
    expect(editorText()).toBe("Text of a. Mine.");
    expect(a.html.trim()).toBe("<p>Text of a. Mine.</p>");
    expect(copies()).toEqual([]);
  });
});

describe("a conflict", () => {
  it("Keep mine asks for a new version and leaves details only they changed", async () => {
    const a = add("a");
    await open("/drafts/a");
    Object.assign(a, { html: "<p>Theirs.</p>", meta_description: "Theirs", revision: 2 });
    await type(" Mine.");
    await saved();
    await press("Keep mine");
    await wait(100);
    expect(puts().at(-1)?.body).toMatchObject({
      base_revision: 2,
      force_new_version: true,
      html: expect.stringContaining("Text of a. Mine."),
    });
    expect(a.html).toContain("Text of a. Mine.");
    expect(a.meta_description).toBe("Theirs");
  });

  it("merges without asking when only a detail was changed here", async () => {
    storeCopy("a", { tags: ["mine"] });
    const a = add("a");
    await open("/drafts/a");
    Object.assign(a, { html: "<p>Theirs.</p>", revision: 2 });
    await press("Restore my changes");
    await saved();
    expect(findButton("Keep mine")).toBeUndefined();
    expect(a).toMatchObject({ html: "<p>Theirs.</p>", tags: ["mine"] });
    expect(editorText()).toBe("Theirs.");
  });

  it.each([
    ["tags", { tags: ["mine"] }, false],
    ["the meta description", { meta_description: "Mine" }, true],
  ])("changing %s outdates the measurements: %s", async (_name, change, stale) => {
    measured = MEASURED;
    storeCopy("a", change);
    const a = add("a");
    await open("/drafts/a");
    await press("Restore my changes");
    await saved();
    measured = null;
    expect(a.revision).toBe(2);
    expect(host.textContent?.includes("Measurements are out of date")).toBe(stale);
  });

  it("saves typed text without asking when they changed only the tags", async () => {
    const a = add("a");
    await open("/drafts/a");
    Object.assign(a, { tags: ["theirs"], revision: 2 });
    await type(" Mine.");
    await saved();
    expect(findButton("Keep mine")).toBeUndefined();
    expect(a.html.trim()).toBe("<p>Text of a. Mine.</p>");
    expect(a.tags).toEqual(["theirs"]);
    expect(copies()).toEqual([]);
  });

  it("keeps their tags when the person leaves while a save is on its way", async () => {
    const a = add("a");
    await open("/drafts/a");
    await type(" One.");
    putGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await saved();
    await type(" Two.");
    await go("/");
    // Any render while the save hangs brings up the question.
    await act(async () => void client.invalidateQueries({ queryKey: qk.articles.detail("a") }));
    await wait(50);
    await press("Leave page");
    Object.assign(a, { tags: ["theirs"], revision: 2 });
    putGate = null;
    await act(async () => release());
    await wait(5000);
    expect(a.html).toContain("Text of a. One. Two.");
    expect(a.tags).toEqual(["theirs"]);
  });

  it("tries again by itself when theirs cannot be loaded", async () => {
    const a = add("a");
    await open("/drafts/a");
    Object.assign(a, { tags: ["theirs"], revision: 2 });
    failLoad = 403;
    await type(" Mine.");
    await saved();
    expect(findButton("Keep mine")).toBeUndefined();
    expect(a.html).toBe("<p>Text of a.</p>");
    failLoad = null;
    await wait(5000);
    expect(a.html.trim()).toBe("<p>Text of a. Mine.</p>");
    expect(a.tags).toEqual(["theirs"]);
  });

  it("Take theirs keeps this text when theirs cannot be loaded", async () => {
    const a = add("a");
    await open("/drafts/a");
    Object.assign(a, { html: "<p>Theirs.</p>", revision: 2 });
    await type(" Mine.");
    await saved();
    failLoad = 403;
    await press("Take theirs");
    expect(editorText()).toBe("Text of a. Mine.");
    expect(copies()).toHaveLength(1);
  });
});

describe("writing a failed article again", () => {
  const retries = () => sent.filter((r) => r.url.endsWith("/retry")).map((r) => r.body);

  it("asks before it replaces a person's edits", async () => {
    const a = add("a", { status: "failed", edited: true });
    await open("/drafts/a");
    await press("Try again");
    expect(retries()).toEqual([{}]);
    expect(a.status).toBe("failed");
    expect(host.textContent).toContain("Write this article again?");
    await press("Replace the edits");
    expect(retries()).toEqual([{}, { replace_edits: true }]);
    expect(a.status).toBe("queued");
  });

  it("asks in the list of drafts too", async () => {
    const a = add("a", { status: "failed", edited: true });
    await open("/drafts");
    await press("Retry");
    expect(a.status).toBe("failed");
    await press("Replace the edits");
    expect(retries()).toEqual([{}, { replace_edits: true }]);
    expect(a.status).toBe("queued");
  });
});
