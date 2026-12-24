import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JobView } from "../api/jobs.js";
import { t } from "../i18n/t.js";
import { JobProgress } from "./JobProgress.js";
import { ToastProvider } from "./Toast.js";

const user = vi.hoisted(() => ({ role: "admin" }));
vi.mock("../auth/auth.js", () => ({ useCurrentUser: () => user }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
let host: HTMLDivElement;

afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function buttons(role: string, type: string, status: JobView["status"]) {
  user.role = role;
  const job: JobView = {
    id: "j1",
    type,
    status,
    steps: [],
    current_step: null,
    attempts: 1,
    max_attempts: 3,
    error: null,
    cancel_requested: false,
    subject_type: null,
    subject_id: null,
    created_at: "2026-01-01T00:00:00.000Z",
    started_at: null,
    finished_at: null,
    run_after: "2026-01-01T00:00:00.000Z",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify(job), { headers: { "content-type": "application/json" } }),
    ),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <JobProgress jobId="j1" title="The task" />
        </ToastProvider>
      </QueryClientProvider>,
    );
  });
  await act(() => new Promise<void>((r) => setTimeout(r, 30)));
  expect(host.textContent).toContain("The task");
  return [...host.querySelectorAll("button")].map((b) => b.textContent);
}

describe("retry and cancel of a job", () => {
  it.each([
    ["editor", "article.write", "failed", [t("job.retry")]],
    ["editor", "article.write", "running", [t("job.cancel")]],
    ["editor", "wordpress.sync", "failed", []],
    ["editor", "wordpress.sync", "running", []],
    ["admin", "wordpress.sync", "failed", [t("job.retry")]],
    ["admin", "wordpress.sync", "running", [t("job.cancel")]],
  ] as const)("%s, %s, %s", async (role, type, status, expected) => {
    expect(await buttons(role, type, status)).toEqual(expected);
  });
});
