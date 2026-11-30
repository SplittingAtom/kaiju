// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { triggerPopoverOpen } from "./trigger-popover-open";

describe("triggerPopoverOpen (KOBE-822)", () => {
  const input = (attrs: Record<string, string>) => {
    const el = document.createElement("textarea");
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  };

  it("is open while assistant-ui links the input to a listbox", () => {
    expect(triggerPopoverOpen(input({ "aria-haspopup": "listbox", "aria-controls": "p1" }))).toBe(
      true,
    );
  });

  it("is closed without that link, whatever aria-expanded says", () => {
    expect(triggerPopoverOpen(input({}))).toBe(false);
    expect(triggerPopoverOpen(input({ "aria-expanded": "true" }))).toBe(false);
    expect(triggerPopoverOpen(input({ "aria-controls": "p1" }))).toBe(false);
    expect(triggerPopoverOpen(input({ "aria-haspopup": "listbox" }))).toBe(false);
  });
});
