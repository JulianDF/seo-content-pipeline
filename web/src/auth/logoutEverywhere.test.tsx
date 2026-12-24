import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n/t.js";
import { LoginPage } from "./LoginPage.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
let host: HTMLDivElement;

afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

/** Opens the login page the way the account menu does, against a server that answers `status`. */
async function logOutEverywhere(status: number) {
  const calls: string[] = [];
  vi.stubGlobal("CSS", { supports: () => false });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      calls.push(`${init?.method ?? "GET"} ${path}`);
      const json = { headers: { "content-type": "application/json" } };
      if (path === "/api/auth/logout-everywhere") {
        return status === 204
          ? new Response(null, { status })
          : new Response(JSON.stringify({ error: "internal" }), { ...json, status });
      }
      const body =
        path === "/api/auth/me" ? { user: { id: "u", username: "ada", role: "admin" } } : {};
      return new Response(JSON.stringify(body), json);
    }),
  );
  const router = createMemoryRouter(
    [
      { path: "/login", element: <LoginPage /> },
      { path: "/ideas", element: <p>ideas</p> },
    ],
    { initialEntries: [{ pathname: "/login", state: { logout: "everywhere" } }] },
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  });
  await act(() => new Promise<void>((r) => setTimeout(r, 50)));
  return { calls, router };
}

describe("log out on all devices", () => {
  it("ends every session once and stays on the login page", async () => {
    const { calls, router } = await logOutEverywhere(204);
    expect(calls.filter((c) => c.startsWith("POST"))).toEqual(["POST /api/auth/logout-everywhere"]);
    expect(router.state.location.pathname).toBe("/login");
    expect(host.textContent).not.toContain(t("login.error.logout_everywhere"));
  });

  it("says so when it failed, because other devices are still signed in", async () => {
    await logOutEverywhere(500);
    expect(host.textContent).toContain(t("login.error.logout_everywhere"));
  });
});
