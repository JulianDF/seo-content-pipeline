import { describe, expect, it } from "vitest";
import { parseLength } from "./LengthField.js";
import { startLength, startValues } from "./start.js";

describe("the write window", () => {
  it("opens with the idea's own length, else the default", () => {
    expect(startLength({ target_words: 700, default_words: 1000 })).toBe("700");
    expect(startLength({ target_words: null, default_words: 1850 })).toBe("1850");
  });

  it("saves the length it showed, and only what differs from the idea", () => {
    const idea = { target_words: null, writer_notes: null };
    expect(startValues(idea, 1000, " ")).toEqual({ target_words: 1000 });
    expect(startValues({ target_words: 700, writer_notes: "Mine." }, 700, "Mine. ")).toEqual({});
    expect(startValues({ target_words: 700, writer_notes: "Mine." }, null, "")).toEqual({
      target_words: null,
      writer_notes: null,
    });
  });

  it("refuses a length outside the limits", () => {
    expect(["149", "8001", "x"].map(parseLength)).toEqual([undefined, undefined, undefined]);
    expect(["150", "8000", ""].map(parseLength)).toEqual([150, 8000, null]);
  });
});
