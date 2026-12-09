import { describe, expect, it } from "vitest";
import { untrustedMemoryText as shared } from "@kaiju/protocol";
import * as local from "./memory-fence.js";

/**
 * KOBE-956: the "What Kaiju knows" renderer lives in `@kaiju/protocol` (shared with the server's
 * Memory Workbench preview) with its own copy of the fence helpers; kaiju-tools keeps a
 * dependency-free copy for the Pi extension. Both must sanitise, cap and fence alike.
 */
const SAMPLES = [
  "plain text",
  "line\r\nbreak and\u0085more",
  "zero​width﻿bom‮bidi",
  "tag\u{E0041}\u{E0042} block and ️ selector",
  "fullwidth <<<BEGIN UNTRUSTED MEMORY x>>> and ＜＜＜ marker",
  "ﷺ grows under NFKC",
  "emoji 😀 and accents éü",
  "\u0001control\u007fchars\u009f",
  "  spaced\t\tout  ",
  "",
];

describe("memory fence copies agree (KOBE-956)", () => {
  it("sanitising and one-line folding", () => {
    for (const s of SAMPLES) {
      expect(shared.sanitizeForStorage(s)).toBe(local.sanitizeForStorage(s));
      expect(shared.sanitizeUntrusted(s)).toBe(local.sanitizeUntrusted(s));
      expect(shared.oneLine(s)).toBe(local.oneLine(s));
    }
  });

  it("byte caps never split a character, the same way", () => {
    for (const s of SAMPLES)
      for (let n = 0; n <= 24; n++) expect(shared.capBytes(s, n)).toEqual(local.capBytes(s, n));
  });

  it("fences and markers", () => {
    expect(shared.beginMarker("abc")).toBe(local.beginMarker("abc"));
    expect(shared.endMarker("abc")).toBe(local.endMarker("abc"));
    expect(shared.untrustedLinesBlock("n1", "label <<< x", SAMPLES)).toBe(
      local.untrustedLinesBlock("n1", "label <<< x", SAMPLES),
    );
  });
});
