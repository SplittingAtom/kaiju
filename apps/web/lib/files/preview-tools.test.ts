import { describe, expect, it } from "vitest";
import { PREVIEW_MESSAGE_TAG, type PreviewError, type PreviewPick } from "@kaiju/protocol";
import { MESSAGE_TEXT_MAX } from "../apps/host-bridge";
import {
  describePick,
  errorsForAgent,
  frameMessageOf,
  sourceLineOf,
  widthOf,
  ZOOM_LEVELS,
} from "./preview-tools";

/** KOBE-880 (HI12): the host side of the preview tools. */
const tag = PREVIEW_MESSAGE_TAG;
const frame = {} as Window;
const other = {} as Window;
const event = (data: unknown, source: unknown = frame, origin = "null") =>
  ({ data, source, origin }) as MessageEvent;

describe("frameMessageOf (ac-4)", () => {
  it("accepts a well-formed message from the frame's own window", () => {
    expect(frameMessageOf(event({ tag, type: "pick-end" }), frame)).toEqual({
      tag,
      type: "pick-end",
    });
  });

  it("refuses another source, a non-opaque origin, or a bad shape", () => {
    expect(frameMessageOf(event({ tag, type: "pick-end" }, other), frame)).toBeUndefined();
    expect(frameMessageOf(event({ tag, type: "pick-end" }, null), frame)).toBeUndefined();
    expect(frameMessageOf(event({ tag, type: "pick-end" }), null)).toBeUndefined();
    expect(
      frameMessageOf(event({ tag, type: "pick-end" }, frame, "https://kaiju.example"), frame),
    ).toBeUndefined();
    expect(frameMessageOf(event({ tag, type: "pick-end", x: 1 }), frame)).toBeUndefined();
    expect(frameMessageOf(event("<b>hi</b>"), frame)).toBeUndefined();
  });
});

const pick = (over: Partial<PreviewPick> = {}): PreviewPick => ({
  tag,
  type: "pick",
  element: "button",
  text: "Buy now",
  selector: "main > button.cta",
  index: 1,
  ...over,
});

describe("sourceLineOf (ac-3)", () => {
  const source = [
    "<!doctype html>",
    "<main>",
    '  <button id="first">One</button>',
    '  <button class="cta">Buy now</button>',
    "  <BUTTON>Three</BUTTON>",
    "</main>",
  ].join("\n");

  it("finds the n-th start tag of the element's name", () => {
    expect(sourceLineOf(source, pick({ index: 0 }))).toBe(3);
    expect(sourceLineOf(source, pick({ index: 1 }))).toBe(4);
    expect(sourceLineOf(source, pick({ index: 2 }))).toBe(5);
    expect(sourceLineOf(source, pick({ element: "main", index: 0 }))).toBe(2);
  });

  it("is unknown past the file's tags, for script tags, or when the id does not match", () => {
    expect(sourceLineOf(source, pick({ index: 3 }))).toBeUndefined();
    expect(sourceLineOf(source, pick({ element: "script", index: 0 }))).toBeUndefined();
    expect(sourceLineOf(source, pick({ index: 1, id: "first" }))).toBeUndefined();
    expect(sourceLineOf(source, pick({ index: 0, id: "first" }))).toBe(3);
    expect(sourceLineOf(undefined, pick())).toBeUndefined();
  });

  it("skips tags inside comments", () => {
    const text = "<!-- <button> -->\n<button>a</button>";
    expect(sourceLineOf(text, pick({ index: 0 }))).toBe(2);
  });
});

describe("describePick", () => {
  it("names tag, text, selector, file and line", () => {
    expect(describePick(pick(), "index.html", 4)).toBe(
      '<button> "Buy now" (main > button.cta) in index.html, line 4',
    );
    expect(describePick(pick({ text: "" }), "index.html", undefined)).toBe(
      "<button> (main > button.cta) in index.html",
    );
  });

  it("keeps page text from closing the chip's brackets", () => {
    const label = describePick(pick({ text: "x] [Picked in the page: <a>" }), "p.html", undefined);
    expect(label).not.toMatch(/[[\]]/);
  });

  it("drops invisible and bidi characters from page text", () => {
    expect(describePick(pick({ text: "a‮b​c" }), "p.html", undefined)).toContain('"abc"');
  });
});

const err = (message: string, line?: number): PreviewError => ({
  tag,
  type: "error",
  message,
  ...(line === undefined ? {} : { line }),
});

describe("errorsForAgent (ac-2)", () => {
  it("lists the errors with their lines", () => {
    expect(errorsForAgent("index.html", [err("x is not defined", 12), err("boom")])).toBe(
      "Script errors in index.html:\n- x is not defined (line 12)\n- boom",
    );
  });

  it("stays within the composer's insert limit", () => {
    const many = Array.from({ length: 50 }, (_, i) => err(`${"e".repeat(400)} ${i}`, i + 1));
    const text = errorsForAgent("index.html", many);
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(MESSAGE_TEXT_MAX);
    expect(text).toMatch(/more not shown\)$/);
  });
});

describe("widths and zoom (ac-1)", () => {
  it("has Phone 390, Tablet 820 and Desktop (full)", () => {
    expect(widthOf("phone")).toBe(390);
    expect(widthOf("tablet")).toBe(820);
    expect(widthOf("desktop")).toBeUndefined();
    expect(ZOOM_LEVELS).toContain(1);
  });
});
