import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { t } from "../i18n/t.js";
import { UnsavedProvider, useUnsaved } from "./useUnsaved.js";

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
  host.remove();
});

function Form({ name }: { name: string }) {
  const [dirty, setDirty] = useState(false);
  useUnsaved(dirty);
  return (
    <button type="button" onClick={() => setDirty((d) => !d)}>
      {name}
    </button>
  );
}

async function render() {
  const router = createMemoryRouter(
    [
      {
        path: "/settings",
        element: (
          <UnsavedProvider>
            <Outlet />
          </UnsavedProvider>
        ),
        children: [
          {
            path: "one",
            element: (
              <>
                <Form name="first" />
                <Form name="second" />
              </>
            ),
          },
          { path: "two", element: <p>two</p> },
        ],
      },
    ],
    { initialEntries: ["/settings/one"] },
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(<RouterProvider router={router} />));
  return router;
}

const button = (label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement;
const press = (label: string) => act(async () => button(label).click());
const prompts = () => host.querySelectorAll("dialog[open]").length;

describe("one leave guard for several forms", () => {
  it("does not ask when nothing changed, or after the change is gone", async () => {
    const router = await render();
    await press("first");
    await press("first");
    await act(() => router.navigate("/settings/two"));
    expect(prompts()).toBe(0);
    expect(router.state.location.pathname).toBe("/settings/two");
  });

  it("asks once with two unsaved forms, then stays or leaves", async () => {
    const router = await render();
    await press("first");
    await press("second");
    await act(() => router.navigate("/settings/two"));
    expect(prompts()).toBe(1);
    await press(t("leave.stay"));
    expect(router.state.location.pathname).toBe("/settings/one");
    expect(prompts()).toBe(0);
    await act(() => router.navigate("/settings/two"));
    await press(t("leave.leave"));
    expect(router.state.location.pathname).toBe("/settings/two");
    expect(prompts()).toBe(0);
  });

  it("still asks while one of the two is unsaved", async () => {
    const router = await render();
    await press("first");
    await press("second");
    await press("first");
    await act(() => router.navigate("/settings/two"));
    expect(prompts()).toBe(1);
  });
});
