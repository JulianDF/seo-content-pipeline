import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { t } from "../i18n/t.js";
import { Dialog, DialogCancel } from "./Dialog.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeAll(() => {
  // jsdom has the element but not the modal methods.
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

function Harness({ onClose, busy }: { onClose: () => void; busy?: boolean }) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(true);
  return (
    <Dialog
      open={open}
      busy={busy}
      dirty={text !== ""}
      title="New thing"
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) onClose();
      }}
      footer={
        <>
          <DialogCancel>Cancel</DialogCancel>
          <button type="button" onClick={() => setOpen(false)}>
            Save
          </button>
        </>
      }
    >
      <input value={text} onChange={(e) => setText(e.target.value)} />
    </Dialog>
  );
}

function render(busy = false) {
  const onClose = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root?.render(<Harness onClose={onClose} busy={busy} />));
  return onClose;
}

const dialog = () => host.querySelector("dialog") as HTMLDialogElement;
const input = () => host.querySelector("input") as HTMLInputElement;
const button = (label: string) =>
  [...host.querySelectorAll("button")].find(
    (b) => b.textContent === label || b.getAttribute("aria-label") === label,
  ) as HTMLButtonElement;
const asking = () => host.textContent?.includes(t("common.discard.title")) ?? false;
const click = (label: string) => act(() => button(label).click());
const pressEscape = () =>
  act(() => {
    (document.activeElement ?? dialog()).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
function type(value: string) {
  input().focus();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("a dialog with typed text", () => {
  it("closes at once while nothing was typed", () => {
    for (const label of ["Cancel", t("common.close")]) {
      const onClose = render();
      click(label);
      expect(onClose).toHaveBeenCalledTimes(1);
      act(() => root?.unmount());
      host.remove();
    }
    render();
  });

  it("asks first, and keeps the text and the focus on Keep editing", () => {
    const onClose = render();
    type("draft");
    click("Cancel");
    expect(asking()).toBe(true);
    expect(document.activeElement).toBe(button(t("common.discard.keep")));
    click(t("common.discard.keep"));
    expect(asking()).toBe(false);
    expect(input().value).toBe("draft");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("takes Escape as keep editing on the confirmation", () => {
    const onClose = render();
    type("draft");
    pressEscape();
    expect(asking()).toBe(true);
    pressEscape();
    expect(asking()).toBe(false);
    expect(document.activeElement).toBe(input());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes on Discard", () => {
    const onClose = render();
    type("draft");
    click(t("common.close"));
    click(t("common.discard.confirm"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog().open).toBe(false);
  });

  it("does not ask when the owner closes it, as after a save", () => {
    render();
    type("draft");
    click("Save");
    expect(dialog().open).toBe(false);
    expect(asking()).toBe(false);
  });

  it("stays closed to Escape and Cancel while busy", () => {
    const onClose = render(true);
    type("draft");
    pressEscape();
    click("Cancel");
    expect(asking()).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });
});
