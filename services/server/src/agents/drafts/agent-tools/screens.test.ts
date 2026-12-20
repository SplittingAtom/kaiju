import { describe, expect, it } from "vitest";
import { parseCalls } from "./dry-run.js";
import { QUOTE_MIN_CHARS, quotesAny } from "./quoted.js";

const source =
  "The northern region's revenue was 4.2 million in the quarter, driven by distributor agreements signed in March and a strong April.";

describe("quoted-data screen (spec 5.10, choice 10)", () => {
  it("refuses 80 consecutive characters of a source, also reflowed", () => {
    const quote = source.slice(10, 10 + QUOTE_MIN_CHARS);
    expect(quotesAny([`Remember this: ${quote}`], [source])).toBe(true);
    expect(quotesAny([quote.replace(/ /g, "\n  ")], [source])).toBe(true);
  });

  it("lets 79 characters and the member's own wording through", () => {
    expect(quotesAny([source.slice(0, QUOTE_MIN_CHARS - 1)], [source])).toBe(false);
    expect(
      quotesAny(["Summarise each region's revenue briefly, in British English."], [source]),
    ).toBe(false);
    expect(quotesAny([source], [])).toBe(false);
  });
});

describe("dry run reply parsing", () => {
  const known = new Set(["read", "grep"]);
  it("keeps only listed tools and object inputs", () => {
    expect(
      parseCalls(
        'Sure: {"calls":[{"tool":"read","input":{"path":"a"}},{"tool":"bash","input":{}},{"tool":"grep","input":[1]}]}',
        known,
      ),
    ).toEqual([
      { tool: "read", input: { path: "a" } },
      { tool: "grep", input: {} },
    ]);
  });
  it("answers null for an unreadable reply", () => {
    expect(parseCalls("no json here", known)).toBeNull();
    expect(parseCalls('{"calls": 3}', known)).toBeNull();
  });
});
