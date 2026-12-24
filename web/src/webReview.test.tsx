import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { useJob } from "./api/jobs.js";
import { LoginPage } from "./auth/LoginPage.js";
import { UnsavedProvider, useUnsaved } from "./hooks/useUnsaved.js";
import PlaybookPage from "./pages/playbook/index.js";
import Brand from "./pages/settings/sections/Brand.js";
import { Prices } from "./pages/settings/sections/models/Prices.js";
import { Roles } from "./pages/settings/sections/models/Roles.js";
import { Email } from "./pages/settings/sections/notifications/Email.js";
import { Events } from "./pages/settings/sections/notifications/Events.js";
import { Webhook } from "./pages/settings/sections/notifications/Webhook.js";
import Writing from "./pages/settings/sections/Writing.js";
import { Guidelines } from "./pages/voice/Guidelines.js";
import { VoiceProfile } from "./pages/voice/VoiceProfile.js";
import { UserMenu } from "./shell/UserMenu.js";
import { ToastProvider } from "./ui/Toast.js";

const user = vi.hoisted(() => ({ role: "admin", username: "ada" }));
vi.mock("./auth/auth.js", async (load) => ({
  ...(await load<typeof import("./auth/auth.js")>()),
  useCurrentUser: () => user,
}));
// The real menu opens on pointer events jsdom does not have.
vi.mock("./ui/Menu.js", () => {
  const Plain = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Menu: Plain,
    MenuTrigger: Plain,
    MenuContent: Plain,
    MenuLabel: Plain,
    MenuRadioGroup: Plain,
    MenuRadioItem: Plain,
    MenuSeparator: () => null,
    MenuItem: ({ children, onSelect }: { children: ReactNode; onSelect: () => void }) => (
      <button type="button" onClick={onSelect}>
        {children}
      </button>
    ),
  };
});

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

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  sessionStorage.clear();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Server = {
  /** GET bodies by path. A number is answered as that error status. */
  get: Record<string, unknown>;
  calls: string[];
};

/** A fake API. PUT answers with what `saved` makes of the sent body. */
function serve(
  get: Record<string, unknown>,
  saved: (path: string, body: never) => unknown = () => ({}),
) {
  const server: Server = { get, calls: [] };
  vi.stubGlobal("CSS", { supports: () => false });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      const path = url.pathname;
      const method = init?.method ?? "GET";
      server.calls.push(`${method} ${path}`);
      const body =
        method === "PUT"
          ? saved(path, JSON.parse(String(init?.body)) as never)
          : method === "GET"
            ? (server.get[path + url.search] ?? server.get[path] ?? {})
            : {};
      return new Response(JSON.stringify(typeof body === "number" ? { error: "nope" } : body), {
        status: typeof body === "number" ? body : 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return server;
}

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)));

async function mount(element: ReactNode, routes: { path: string; element: ReactNode }[] = []) {
  const router = createMemoryRouter(
    [{ path: "/", element }, { path: "/other", element: <p>other</p> }, ...routes],
    { initialEntries: ["/"] },
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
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
  const refetch = async () => {
    await act(async () => {
      await client.invalidateQueries();
    });
    await settle();
  };
  return { router, client, refetch };
}

const guarded = (node: ReactNode) => <UnsavedProvider>{node}</UnsavedProvider>;

type Box = HTMLInputElement | HTMLTextAreaElement;
const boxes = () => [...host.querySelectorAll<Box>("input, textarea")];
const boxWith = (value: string) => {
  const box = boxes().find((b) => b.value === value);
  if (!box) throw new Error(`no box with "${value}": ${boxes().map((b) => b.value)}`);
  return box;
};
async function type(box: Box, value: string) {
  await act(async () => {
    const proto = Object.getPrototypeOf(box) as object;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(box, value);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const button = (name: string) => {
  const found = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
  if (!found) throw new Error(`no button "${name}"`);
  return found;
};
async function click(el: HTMLElement) {
  await act(async () => el.click());
  await settle();
}

const at = "2026-01-01T00:00:00.000Z";

describe("typed text survives a background refetch", () => {
  const voice = (content: string, updated_at = at) => ({
    profile: { id: "v", title: "Voice", source: "manual", content, created_at: at, updated_at },
  });
  const guidelines = (text: string) => ({ key: "editorial_guidelines", value: { text } });
  const webhook = (url: string, last_checked_at: string | null = null) => ({
    connection: {
      url,
      events: [],
      allow_private: false,
      has_secret: true,
      status: "ok",
      last_checked_at,
      last_error: null,
    },
  });
  const email = (host_: string, from = "a@example.com") => ({
    connection: {
      host: host_,
      port: 587,
      secure: "starttls",
      from,
      to: ["b@example.com"],
      allow_private: false,
      has_login: false,
      status: "ok",
      last_checked_at: null,
      last_error: null,
    },
  });
  const writer = (default_words: number, searches_per_article = 3) => ({
    key: "writer_settings",
    value: {
      default_words,
      auto_generate_images: false,
      editor_edits: true,
      searches_per_article,
    },
  });
  const pricing = (input: number) => ({
    key: "pricing",
    value: { "model-a": { input_per_mtok: input, output_per_mtok: 2 } },
  });
  const brand = (name: string, updated_at: string) => ({
    name,
    accent: "#1d4ed8",
    logo_light_url: null,
    logo_dark_url: null,
    favicon_url: null,
    updated_at,
  });

  const forms: [string, ReactNode, string, unknown, unknown, string][] = [
    [
      "voice profile",
      <VoiceProfile key="f" canEdit language="en" />,
      "/api/voice",
      voice("Old."),
      voice("Learned.", "2026-02-01T00:00:00.000Z"),
      "Old.",
    ],
    [
      "guidelines",
      <Guidelines key="f" />,
      "/api/settings/editorial_guidelines",
      guidelines("Old."),
      guidelines("Theirs."),
      "Old.",
    ],
    [
      "webhook",
      <Webhook key="f" />,
      "/api/notifications/webhook",
      webhook("https://a.example.com"),
      webhook("https://a.example.com", at),
      "https://a.example.com",
    ],
    [
      "email",
      <Email key="f" />,
      "/api/notifications/email",
      email("mail.example.com"),
      email("other.example.com"),
      "mail.example.com",
    ],
    [
      "default length",
      <Writing key="f" />,
      "/api/settings/writer_settings",
      writer(900),
      writer(1200),
      "900",
    ],
    [
      "searches per article",
      <Writing key="f" />,
      "/api/settings/writer_settings",
      writer(900, 3),
      writer(900, 7),
      "3",
    ],
    ["prices", <Prices key="f" />, "/api/settings/pricing", pricing(1), pricing(9), "1"],
    ["brand", <Brand key="f" />, "/api/brand", brand("Ours", at), brand("Ours", `${at}1`), "Ours"],
  ];

  it.each(forms)("%s", async (_name, element, path, before, after, shown) => {
    const server = serve({
      [path]: before,
      "/api/usage/limit-status": {
        monthly_usd: null,
        spent_usd: 0,
        unknown_cost_calls: 0,
        reached: false,
      },
    });
    const { refetch } = await mount(guarded(element));
    const box = boxWith(shown);
    await type(box, "55");
    server.get[path] = after;
    await refetch();
    expect(box.isConnected).toBe(true);
    expect(box.value).toBe("55");
    // A refetch that fails keeps the form too.
    server.get[path] = 500;
    await refetch();
    expect(box.isConnected).toBe(true);
    expect(box.value).toBe("55");
  });

  it("follows the server where nothing was typed", async () => {
    const server = serve({ "/api/notifications/email": email("mail.example.com") });
    const { refetch } = await mount(guarded(<Email />));
    await type(boxWith("mail.example.com"), "typed.example.com");
    server.get["/api/notifications/email"] = email("mail.example.com", "new@example.com");
    await refetch();
    boxWith("typed.example.com");
    boxWith("new@example.com");
  });

  it("shows what was saved, then follows the server again", async () => {
    const path = "/api/settings/editorial_guidelines";
    const server = serve(
      { [path]: guidelines("Old.") },
      (_p, body: { value: { text: string } }) => {
        server.get[path] = guidelines(body.value.text);
        return server.get[path];
      },
    );
    const { refetch } = await mount(guarded(<Guidelines />));
    const box = boxWith("Old.");
    await type(box, "Mine.");
    await click(button("Save guidelines"));
    expect(box.value).toBe("Mine.");
    server.get[path] = guidelines("Theirs.");
    await refetch();
    expect(box.value).toBe("Theirs.");
  });

  it("keeps a ticked event", async () => {
    const path = "/api/notifications/settings";
    const value = (digest: string) => ({
      settings: { email_kinds: [], webhook_kinds: [], digest },
    });
    const server = serve({ [path]: value("immediate") });
    const { refetch } = await mount(guarded(<Events />));
    const tick = host.querySelector<HTMLInputElement>('input[type="checkbox"]') as HTMLInputElement;
    await click(tick);
    server.get[path] = value("hourly");
    await refetch();
    expect(tick.isConnected).toBe(true);
    expect(tick.checked).toBe(true);
    expect(host.querySelector<HTMLInputElement>('input[value="hourly"]')?.checked).toBe(true);
  });

  it("keeps a typed model name", async () => {
    const role = (model: string) => ({
      roles: [
        {
          role: "writing",
          provider: "anthropic",
          model,
          enabled: true,
          effort: null,
          source: "settings",
          available_providers: ["anthropic"],
          problem: null,
        },
      ],
    });
    const server = serve({
      "/api/settings/models": role("model-a"),
      "/api/settings/providers": { providers: [] },
    });
    const { refetch } = await mount(guarded(<Roles />));
    await click(host.querySelector("button[aria-expanded]") as HTMLElement);
    const box = boxWith("model-a");
    await type(box, "model-mine");
    server.get["/api/settings/models"] = role("model-b");
    await refetch();
    expect(box.value).toBe("model-mine");
  });
});

describe("playbook review decisions", () => {
  const snapshot = {
    key: "r1",
    title: "Lead with the answer",
    body: "Body.",
    why: "",
    applies_to: "",
    set_aside_when: "",
    evidence_level: "documented",
    category: "structure",
    sources: [],
    evidence: {},
    status: "active",
  };
  const proposal = {
    id: "p1",
    source: "research",
    summary: "One change",
    status: "pending",
    job_id: null,
    created_at: at,
    decided_at: null,
    decided_by: null,
    run_report: null,
  };
  const change = {
    id: "c1",
    action: "add",
    rule_id: null,
    rule_key: "r1",
    before: null,
    after: snapshot,
    rationale: "",
    citations: [],
    evidence: {},
    status: "pending",
    decision_reason: null,
    edited: null,
  };

  it("survive a change of tab and are asked about before leaving", async () => {
    const list = serve({
      "/api/playbook": {
        version: { id: "v", number: 1 },
        rule_count: 0,
        categories: [],
        not_enforced: [],
        pending_proposals: 1,
      },
      "/api/playbook/proposals?status=pending": { proposals: [{ ...proposal, change_count: 1 }] },
      "/api/playbook/proposals": { proposals: [] },
      "/api/playbook/proposals/p1": { proposal: { ...proposal, changes: [change] } },
    });
    const { router } = await mount(<PlaybookPage />);
    await click(button("Accept"));
    const tab = (name: string) =>
      [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((x) =>
        x.textContent?.startsWith(name),
      ) as HTMLElement;
    for (const name of ["Rules", "Proposals"]) {
      await act(async () => {
        tab(name).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
      });
      await settle();
    }
    expect(list.calls).toContain("GET /api/playbook/proposals/p1");
    expect(button("Accept").getAttribute("aria-pressed")).toBe("true");
    await act(async () => {
      await router.navigate("/other");
    });
    expect(router.state.location.pathname).toBe("/");
    expect(host.querySelector("dialog[open]")).not.toBeNull();
  });
});

function UnsavedForm() {
  useUnsaved(true);
  return <UserMenu />;
}

describe("log out", () => {
  const serveSession = () =>
    serve({
      "/api/auth/me": { user: { id: "u", username: "ada", role: "admin", createdAt: at } },
    });

  it("asks about unsaved input before the session ends", async () => {
    const server = serveSession();
    const { router } = await mount(guarded(<UnsavedForm />), [
      { path: "/login", element: <LoginPage /> },
    ]);
    await click(button("Log out"));
    expect(host.querySelector("dialog[open]")).not.toBeNull();
    expect(router.state.location.pathname).toBe("/");
    expect(server.calls).not.toContain("POST /api/auth/logout");
  });

  it("ends the session once when nothing is unsaved", async () => {
    const server = serveSession();
    const { router } = await mount(<UserMenu />, [{ path: "/login", element: <LoginPage /> }]);
    await click(button("Log out"));
    await settle();
    expect(router.state.location.pathname).toBe("/login");
    expect(server.calls.filter((c) => c === "POST /api/auth/logout")).toHaveLength(1);
  });
});

describe("calendar dates", () => {
  const zone = process.env.TZ;
  afterEach(() => {
    process.env.TZ = zone;
    vi.resetModules();
  });

  it.each([
    ["America/Los_Angeles", "Nov 30, 2026"],
    ["Pacific/Auckland", "Dec 1, 2026"],
  ])("show the same day in %s", async (tz, localDay) => {
    process.env.TZ = tz;
    vi.resetModules();
    const { formatDate } = await import("./i18n/t.js");
    expect(formatDate("2026-12-01")).toBe("Dec 1, 2026");
    // A timestamp stays in local time: 05:00 UTC is still the evening before out west.
    expect(formatDate("2026-12-01T05:00:00.000Z")).toBe(localDay);
  });
});

let seenStatus: string | undefined;
function Watch() {
  seenStatus = useJob("j1").data?.status;
  return null;
}

describe("job polling", () => {
  const job = (status: string) => ({
    id: "j1",
    type: "t",
    status,
    steps: [],
    current_step: null,
    attempts: 1,
    max_attempts: 3,
    error: null,
    cancel_requested: false,
    subject_type: null,
    subject_id: null,
    created_at: at,
    started_at: null,
    finished_at: null,
    run_after: at,
  });
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  async function watch(answer: unknown) {
    vi.useFakeTimers();
    const server = serve({ "/api/jobs/j1": answer });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.mount();
    host = document.createElement("div");
    root = createRoot(host);
    act(() =>
      root?.render(
        <QueryClientProvider client={client}>
          <Watch />
        </QueryClientProvider>,
      ),
    );
    await pass(10);
    return server;
  }

  it("stops on a 404 and forgets the job", async () => {
    sessionStorage.setItem("scp.job.ideas:generate", "j1");
    const server = await watch(404);
    await pass(60_000);
    expect(server.calls).toHaveLength(1);
    expect(sessionStorage.getItem("scp.job.ideas:generate")).toBeNull();
  });

  it("slows down while the server cannot be reached", async () => {
    const server = await watch(502);
    await pass(60_000);
    // 30 calls at the steady 2 seconds.
    expect(server.calls.length).toBeGreaterThan(2);
    expect(server.calls.length).toBeLessThan(8);
    server.get["/api/jobs/j1"] = job("running");
    await pass(30_000);
    const before = server.calls.length;
    await pass(6_000);
    expect(server.calls.length - before).toBe(3);
  });

  it("rests in a hidden tab and sees the end when shown again", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get");
    const show = async (state: DocumentVisibilityState) => {
      visibility.mockReturnValue(state);
      await act(async () => void window.dispatchEvent(new Event("visibilitychange")));
      await pass(10);
    };
    const server = await watch(job("running"));
    await show("hidden");
    server.get["/api/jobs/j1"] = job("succeeded");
    const before = server.calls.length;
    await pass(60_000);
    expect(server.calls).toHaveLength(before);
    await show("visible");
    expect(seenStatus).toBe("succeeded");
    visibility.mockRestore();
  });
});
