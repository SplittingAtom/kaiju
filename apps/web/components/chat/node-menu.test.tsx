// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NodeMenu } from "./tree-actions";
import { ICON_TINT } from "../ui/icon-tint";

afterEach(cleanup);

/**
 * KOBE-897: the chat gives a plain button 0.75rem of side padding and a border; in the size-6 box
 * that left no room and the glyph collapsed to nothing. The trigger opts out through data-slot
 * (chat-global.css) and keeps its icon at 1rem without shrinking.
 */
it("renders a visible icon in the actions trigger", () => {
  render(<NodeMenu name="Hello" items={[]} open={false} onOpenChange={vi.fn()} onPick={vi.fn()} />);
  const button = screen.getByRole("button", { name: "Actions for Hello" });
  expect(button.getAttribute("data-slot")).toBeTruthy();
  expect(button.className).toContain("size-6");
  const svg = button.querySelector("svg");
  expect(svg).not.toBeNull();
  expect(svg?.getAttribute("class")).toMatch(/\bsize-4\b/);
  expect(svg?.getAttribute("class")).toMatch(/\bshrink-0\b/);
  expect(svg?.getAttribute("stroke")).toBe("currentColor");
});

/**
 * KOBE-898: the icon sweep found the trigger's ⋯ in the text colour while the preset's icon colour
 * (KOBE-912, `--kaiju-icon-color`) tints every other quiet icon control: it takes ICON_TINT.
 */
it("tints the actions trigger's icon like the other quiet icon controls", () => {
  render(<NodeMenu name="Hello" items={[]} open={false} onOpenChange={vi.fn()} onPick={vi.fn()} />);
  const button = screen.getByRole("button", { name: "Actions for Hello" });
  for (const cls of ICON_TINT.split(" ")) expect(button.classList).toContain(cls);
});
