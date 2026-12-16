// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import { Sparkline, sparklineCoords } from "./sparkline";

// KOBE-978: the console tiles' sparkline.

afterEach(cleanup);

const points = [3, 0, 5, 2].map((value, i) => ({ value, label: `Day ${i + 1}: ${value} runs` }));

describe("sparklineCoords", () => {
  it("scales from the series' minimum to its maximum, left to right", () => {
    const c = sparklineCoords([3, 0, 5, 2]);
    expect(c.map((p) => Math.round(p.x))).toEqual([0, 33, 67, 100]);
    const ys = c.map((p) => p.y);
    // The maximum is highest (smallest y), the minimum lowest.
    expect(Math.min(...ys)).toBe(ys[2]);
    expect(Math.max(...ys)).toBe(ys[1]);
  });

  it("lays a flat or single-point series on the baseline", () => {
    const flat = sparklineCoords([0, 0, 0]);
    expect(new Set(flat.map((p) => p.y)).size).toBe(1);
    expect(sparklineCoords([4])).toEqual([{ x: 50, y: flat[0]?.y }]);
    expect(sparklineCoords([])).toEqual([]);
  });
});

describe("Sparkline", () => {
  it("hides the drawing from screen readers and gives them the summary", () => {
    const { container } = render(
      <Sparkline name="Runs by day" summary="4-day trend: 3, 0, 5, 2 runs" points={points} />,
    );
    expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByText("4-day trend: 3, 0, 5, 2 runs").className).toMatch(/sr-only/);
  });

  it("shows each day's value on focus with the arrow keys; Escape hides it", () => {
    render(<Sparkline name="Runs by day" summary="s" points={points} />);
    const area = screen.getByRole("group", { name: "Runs by day" });
    fireEvent.focus(area);
    expect(screen.getByRole("tooltip").textContent).toBe("Day 4: 2 runs");
    expect(area.getAttribute("aria-describedby")).toBe(screen.getByRole("tooltip").id);
    fireEvent.keyDown(area, { key: "ArrowLeft" });
    expect(screen.getByRole("tooltip").textContent).toBe("Day 3: 5 runs");
    fireEvent.keyDown(area, { key: "Home" });
    expect(screen.getByRole("tooltip").textContent).toBe("Day 1: 3 runs");
    fireEvent.keyDown(area, { key: "ArrowLeft" });
    expect(screen.getByRole("tooltip").textContent).toBe("Day 1: 3 runs");
    fireEvent.keyDown(area, { key: "End" });
    expect(screen.getByRole("tooltip").textContent).toBe("Day 4: 2 runs");
    fireEvent.keyDown(area, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.keyDown(area, { key: "ArrowLeft" });
    expect(screen.getByRole("tooltip").textContent).toBe("Day 3: 5 runs");
    fireEvent.blur(area);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("follows the pointer and hides when it leaves", () => {
    render(<Sparkline name="Runs by day" summary="s" points={points} />);
    const area = screen.getByRole("group", { name: "Runs by day" });
    area.getBoundingClientRect = () =>
      ({ left: 0, width: 300, top: 0, height: 28, right: 300, bottom: 28 }) as DOMRect;
    fireEvent.pointerMove(area, { clientX: 110 });
    expect(screen.getByRole("tooltip").textContent).toBe("Day 2: 0 runs");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerMove(area, { clientX: 110 });
    fireEvent.pointerLeave(area);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("has no axe violations, with the tooltip open too", async () => {
    const { container } = render(
      <Sparkline name="Runs by day" summary="4-day trend: 3, 0, 5, 2 runs" points={points} />,
    );
    const opts = {
      runOnly: { type: "tag" as const, values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    };
    expect((await axe.run(container, opts)).violations.map((v) => v.id)).toEqual([]);
    fireEvent.focus(screen.getByRole("group"));
    expect((await axe.run(container, opts)).violations.map((v) => v.id)).toEqual([]);
  });

  it("renders only the summary without points", () => {
    const { container } = render(<Sparkline name="n" summary="No data" points={[]} />);
    expect(container.querySelector("svg")).toBeNull();
    expect(screen.getByText("No data")).toBeTruthy();
  });
});
