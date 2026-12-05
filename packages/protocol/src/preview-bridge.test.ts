import { describe, expect, it } from "vitest";
import {
  PREVIEW_BRIDGE,
  PREVIEW_BRIDGE_JS,
  PREVIEW_ERROR_MESSAGE_MAX,
  PREVIEW_MESSAGE_TAG,
  PREVIEW_PICK_TEXT_MAX,
  previewFrameMessageSchema,
} from "./preview-bridge.js";

/** KOBE-880 (HI12): the preview bridge's messages and script. */
const tag = PREVIEW_MESSAGE_TAG;
const ok = (m: unknown) => previewFrameMessageSchema.safeParse(m).success;

describe("previewFrameMessageSchema (ac-4)", () => {
  it("accepts an error, a pick and a pick-end", () => {
    expect(ok({ tag, type: "error", message: "x is not defined", line: 3, column: 9 })).toBe(true);
    expect(ok({ tag, type: "error", message: "boom" })).toBe(true);
    expect(
      ok({
        tag,
        type: "pick",
        element: "button",
        text: "Buy",
        selector: "main > button",
        index: 0,
      }),
    ).toBe(true);
    expect(ok({ tag, type: "pick-end" })).toBe(true);
  });

  it("refuses other tags, types, extra fields and unbounded values", () => {
    expect(ok({ tag: "other", type: "pick-end" })).toBe(false);
    expect(ok({ tag, type: "eval", code: "1" })).toBe(false);
    expect(ok({ tag, type: "pick-end", html: "<b>" })).toBe(false);
    expect(ok({ tag, type: "error", message: "" })).toBe(false);
    expect(ok({ tag, type: "error", message: "e".repeat(PREVIEW_ERROR_MESSAGE_MAX + 1) })).toBe(
      false,
    );
    expect(ok({ tag, type: "error", message: "e", line: 0 })).toBe(false);
    expect(ok({ tag, type: "error", message: "e", line: 1.5 })).toBe(false);
    const pick = { tag, type: "pick", element: "div", text: "", selector: "div", index: 0 };
    expect(ok({ ...pick, text: "t".repeat(PREVIEW_PICK_TEXT_MAX + 1) })).toBe(false);
    expect(ok({ ...pick, element: "<img onerror=x>" })).toBe(false);
    expect(ok({ ...pick, index: -1 })).toBe(false);
    expect(ok({ ...pick, selector: "" })).toBe(false);
    expect(ok(null)).toBe(false);
    expect(ok("pick")).toBe(false);
  });
});

describe("PREVIEW_BRIDGE", () => {
  it("is one inline script with no network, eval or HTML sinks", () => {
    expect(PREVIEW_BRIDGE).toBe(`<script>${PREVIEW_BRIDGE_JS}</script>`);
    expect(PREVIEW_BRIDGE_JS).not.toMatch(/<\/script/i);
    for (const sink of [
      "fetch",
      "XMLHttpRequest",
      "WebSocket",
      "EventSource",
      "sendBeacon",
      "eval",
      "Function(",
      "innerHTML",
      "outerHTML",
      "insertAdjacentHTML",
      "document.write",
      "importScripts",
      "location",
    ]) {
      expect(PREVIEW_BRIDGE_JS, sink).not.toContain(sink);
    }
  });

  it("listens only to its parent and parses as a script", () => {
    expect(PREVIEW_BRIDGE_JS).toContain("if(e.source!==P)return");
    expect(() => new Function(PREVIEW_BRIDGE_JS)).not.toThrow();
  });
});
