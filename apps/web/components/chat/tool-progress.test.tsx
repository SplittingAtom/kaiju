// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ToolProgress } from "./tool-progress";

afterEach(cleanup);

const base = { tool_call_id: "tc1", tool: "mcp__jira__search" };

describe("ToolProgress (KOBE-985)", () => {
  it("shows the message and a bar with progress of total", () => {
    render(<ToolProgress progress={{ ...base, progress: 3, total: 10, message: "Indexing" }} />);
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Indexing");
    expect(status.textContent).toContain("3 of 10");
    const bar = screen.getByLabelText("Progress");
    expect(bar.getAttribute("max")).toBe("10");
    expect(bar.getAttribute("value")).toBe("3");
  });

  it("shows the count alone without a total, and never runs past the total", () => {
    render(<ToolProgress progress={{ ...base, progress: 42 }} />);
    expect(screen.getByRole("status").textContent).toBe("42");
    expect(screen.queryByLabelText("Progress")).toBeNull();
    cleanup();
    render(<ToolProgress progress={{ ...base, progress: 12, total: 10 }} />);
    expect(screen.getByRole("status").textContent).toContain("10 of 10");
  });
});
