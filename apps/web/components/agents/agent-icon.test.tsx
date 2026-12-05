// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { Bot, Brain } from "lucide-react";
import { afterEach, describe, expect, it } from "vitest";
import { AgentIconBadge, AgentIconGlyph, resolveAgentIcon } from "./agent-icon";

/** KOBE-901: one icon resolution for the builder, the composer chip and the Steering panel. */
afterEach(cleanup);

describe("resolveAgentIcon", () => {
  it("maps an icon-set name to its glyph", () => {
    expect(resolveAgentIcon("brain")).toEqual({ kind: "glyph", Icon: Brain });
  });

  it("keeps a stored emoji as text", () => {
    expect(resolveAgentIcon("📊")).toEqual({ kind: "text", text: "📊" });
    expect(resolveAgentIcon(" 🤖 ")).toEqual({ kind: "text", text: "🤖" });
  });

  it("falls back to the default agent glyph when missing or unknown", () => {
    for (const icon of [undefined, null, "", "   ", "no-such-icon"]) {
      expect(resolveAgentIcon(icon)).toEqual({ kind: "glyph", Icon: Bot });
    }
  });
});

describe("AgentIconGlyph (the builder's renderer)", () => {
  it("shows nothing for no icon and an unknown name as text", () => {
    const { container, rerender } = render(<AgentIconGlyph name="" />);
    expect(container.textContent).toBe("");
    rerender(<AgentIconGlyph name="no-such-icon" />);
    expect(container.textContent).toBe("no-such-icon");
    rerender(<AgentIconGlyph name="brain" />);
    expect(container.querySelector("svg")).not.toBeNull();
  });
});

describe("AgentIconBadge", () => {
  const tip = () => document.querySelector('[data-slot="tooltip-content"]');

  it("is a round icon with the agent's name as accessible name and tooltip", async () => {
    render(<AgentIconBadge icon="brain" name="Ledger Bot" />);
    const badge = screen.getByRole("img", { name: "Ledger Bot" });
    expect(badge.className).toContain("rounded-full");
    expect(badge.querySelector("svg")).not.toBeNull();
    expect(badge.textContent).toBe("");
    expect(screen.queryByText(/Agent:/)).toBeNull();
    act(() => badge.focus());
    await waitFor(() => expect(tip()?.textContent).toContain("Ledger Bot"));
  });

  it("shows an emoji as text and a default glyph without an icon", () => {
    render(
      <>
        <AgentIconBadge icon="📊" name="Charts" />
        <AgentIconBadge icon={null} name="Plain" />
      </>,
    );
    expect(screen.getByRole("img", { name: "Charts" }).textContent).toBe("📊");
    expect(screen.getByRole("img", { name: "Plain" }).querySelector("svg")).not.toBeNull();
  });
});
