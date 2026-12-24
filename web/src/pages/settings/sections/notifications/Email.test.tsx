import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UnsavedProvider } from "../../../../hooks/useUnsaved.js";
import { t } from "../../../../i18n/t.js";
import { ToastProvider } from "../../../../ui/Toast.js";
import { Email } from "./Email.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
let host: HTMLDivElement;

afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const connection = {
  host: "smtp.example.com",
  port: 587,
  secure: "starttls",
  from: "pipeline@example.com",
  to: ["me@example.com"],
  allow_private: false,
  has_login: true,
  status: "ok",
  last_checked_at: null,
  last_error: null,
};
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 30)));

async function render(refuse = false) {
  const puts: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: string, init?: RequestInit) => {
      const put = init?.method === "PUT";
      if (put) puts.push(JSON.parse(String(init?.body)));
      const refused = put && refuse;
      return new Response(
        JSON.stringify(refused ? { error: "password_required" } : { connection }),
        {
          status: refused ? 400 : 200,
          headers: { "content-type": "application/json" },
        },
      );
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const router = createMemoryRouter([
    {
      path: "*",
      element: (
        <UnsavedProvider>
          <Email />
        </UnsavedProvider>
      ),
    },
  ]);
  await act(async () => {
    root?.render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </QueryClientProvider>,
    );
  });
  await settle();
  return puts;
}

const field = (label: string) =>
  [...host.querySelectorAll("label")].find((l) => l.textContent?.startsWith(label))
    ?.control as HTMLInputElement;
function type(label: string, value: string) {
  const input = field(label);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function save() {
  act(() => host.querySelector("form")?.requestSubmit());
  await settle();
}
const why = t("settings.notif.email.error.loginAgain");
const passwordError = () => {
  const ids = field(t("settings.notif.email.password")).getAttribute("aria-describedby") ?? "";
  return ids
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
};

describe("the saved login of the email server", () => {
  it("must be entered again for another server, and the password field says why", async () => {
    const puts = await render();
    expect(field(t("settings.notif.email.password"))).toBeUndefined();
    type(t("settings.notif.email.host"), "smtp.other.example");
    await save();
    expect(puts).toEqual([]);
    expect(passwordError()).toContain(why);

    type(t("settings.notif.email.username"), "me");
    type(t("settings.notif.email.password"), "new-secret");
    await save();
    expect(puts).toMatchObject([
      { host: "smtp.other.example", username: "me", password: "new-secret" },
    ]);
  });

  it("stays for the same server in another case", async () => {
    const puts = await render();
    type(t("settings.notif.email.host"), "SMTP.example.com");
    await save();
    expect(puts).toHaveLength(1);
    expect(puts[0]).not.toHaveProperty("password");
  });

  it("shows a refusal of the server at the password field", async () => {
    await render(true);
    await save();
    expect(passwordError()).toContain(why);
  });
});
