import { describe, expect, it } from "vitest";
import {
  CONTENT_REQUIRED_MESSAGE,
  PLACEHOLDER_WORDS,
  isPlaceholderContent,
  isRevisablePageKind,
  useFileMessage,
} from "./content-checks.js";

describe("isPlaceholderContent (KOBE-875, HI2)", () => {
  it("lists a short set of known placeholder words, lower case", () => {
    expect(PLACEHOLDER_WORDS).toContain("placeholder");
    expect(PLACEHOLDER_WORDS.length).toBeLessThan(25);
    for (const w of PLACEHOLDER_WORDS) expect(w).toBe(w.toLowerCase());
  });

  it.each([
    "",
    "   ",
    "\n\t \n",
    "PLACEHOLDER",
    "  placeholder\n",
    "Placeholder.",
    "TODO",
    "TBD",
    "tba",
    "lorem",
    "Lorem ipsum",
    "xxx",
    "test",
    "dummy",
    "sample",
    "content",
    "WIP",
    "...",
    "…",
    "<placeholder>",
    "[placeholder]",
    "{{content}}",
    "PLACEHOLDER_CONTENT",
    "placeholder-content",
    "(TBD)",
  ])("refuses %j", (content) => {
    expect(isPlaceholderContent(content)).toBe(true);
  });

  it.each([
    "OK",
    "Done",
    "Budget",
    "Itinerary",
    "Hello",
    "# Plan\nFirst step",
    "<!doctype html><html><body><p>Hi</p></body></html>",
    "a,b\n1,2",
    "graph TD; A-->B",
    "42",
    "3.14",
    "Hello world",
    "<p>x</p>",
    "<svg/>",
    "print(1)",
    "testing",
    "content_type",
    "lorem ipsum dolor sit amet",
  ])("accepts %j", (content) => {
    expect(isPlaceholderContent(content)).toBe(false);
  });
});

describe("isRevisablePageKind", () => {
  it("is html and markdown only", () => {
    expect(isRevisablePageKind("html")).toBe(true);
    expect(isRevisablePageKind("markdown")).toBe(true);
    for (const kind of ["svg", "mermaid", "code", "csv"]) {
      expect(isRevisablePageKind(kind)).toBe(false);
    }
  });
});

describe("model-facing messages", () => {
  it("content_required says to send the real content in one call", () => {
    expect(CONTENT_REQUIRED_MESSAGE).toMatch(/the content is empty or a placeholder/);
    expect(CONTENT_REQUIRED_MESSAGE).toMatch(
      /create the artifact with its real content in one call/,
    );
  });

  it("use_file names the file and points to open_file", () => {
    const message = useFileMessage("trips/itinerary.html");
    expect(message).toContain("/workspace/trips/itinerary.html");
    expect(message).toContain("open_file");
    expect(message).toContain("propose_file_edit");
  });
});
