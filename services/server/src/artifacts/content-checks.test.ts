import { describe, expect, it } from "vitest";
import {
  CONTENT_REQUIRED_MESSAGE,
  isPlaceholderContent,
  isRevisablePageKind,
  useFileMessage,
} from "./content-checks.js";

describe("isPlaceholderContent (KOBE-875, HI2)", () => {
  it.each([
    "",
    "   ",
    "\n\t \n",
    "PLACEHOLDER",
    "  placeholder\n",
    "TODO",
    "TBD",
    "...",
    "…",
    "<placeholder>",
    "[content]",
    "{{content}}",
    "lorem",
  ])("refuses %j", (content) => {
    expect(isPlaceholderContent(content)).toBe(true);
  });

  it.each([
    "# Plan\nFirst step",
    "<!doctype html><html><body><p>Hi</p></body></html>",
    "a,b\n1,2",
    "graph TD; A-->B",
    "42",
    "3.14",
    "Hello world",
    "x".repeat(41),
    "<p>x</p>",
    "<svg/>",
    "print(1)",
    "a,b",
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
  it("content_required says to send the complete content in one call", () => {
    expect(CONTENT_REQUIRED_MESSAGE).toMatch(/complete content/);
    expect(CONTENT_REQUIRED_MESSAGE).toMatch(/placeholder/i);
  });

  it("use_file names the file and points to open_file", () => {
    const message = useFileMessage("trips/itinerary.html");
    expect(message).toContain("/workspace/trips/itinerary.html");
    expect(message).toContain("open_file");
    expect(message).toContain("propose_file_edit");
  });
});
