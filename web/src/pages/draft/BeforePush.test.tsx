import type { BeforePush as OpenPoints } from "@scp/shared/wordpress";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { BeforePush } from "./BeforePush.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeAll(() => {
  // jsdom has no dialog methods.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

let root: Root | undefined;
let host: HTMLDivElement;

async function lines(live_post: OpenPoints["live_post"], refresh = true): Promise<string[]> {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const noop = () => {};
  await act(async () => {
    root?.render(
      <BeforePush
        points={{
          images_without_alt: { featured: false, sections: 0, text: 1 },
          refresh,
          live_post,
        }}
        pushing={false}
        onPush={noop}
        onClose={noop}
        onShowImages={noop}
      />,
    );
  });
  return [...document.querySelectorAll("li")].map((li) => li.textContent ?? "");
}

afterEach(() => {
  act(() => root?.unmount());
  host.remove();
});

describe("before a refresh is pushed", () => {
  it("lists what the live post has and this version lacks", async () => {
    const shown = await lines({ lost_images: 3, lost_embeds: 1, lost_links: 2, modified: true });
    expect(shown).toContain("The live post has 3 images that this version does not have.");
    expect(shown).toContain(
      "The live post has 1 embed, such as a video or a form, that this version does not have.",
    );
    expect(shown).toContain("The live post has 2 links that this version does not have.");
    expect(shown.some((l) => l.includes("added by your theme or plugins"))).toBe(true);
    expect(shown).toContain("The live post was changed after this refresh was started.");
  });

  it("shows only the points that apply", async () => {
    const shown = await lines({ lost_images: 0, lost_embeds: 0, lost_links: 0, modified: false });
    expect(shown.filter((l) => l.includes("live post"))).toEqual([]);
    expect(shown).toHaveLength(2);
  });

  it("says when the live post could not be compared, for a refresh only", async () => {
    const missing = "The live post could not be compared with this version.";
    expect(await lines(null)).toContain(missing);
    act(() => root?.unmount());
    host.remove();
    expect(await lines(null, false)).not.toContain(missing);
  });
});
