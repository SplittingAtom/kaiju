// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ToolReview } from "../../../lib/admin/api/site/connectors";
import { ConnectorDetailTools, ExcludedTools } from "./connector-detail-tools";

/** KOBE-1013: admins see which arguments travel as headers, and which tools were left out. */
afterEach(() => cleanup());

const tool: ToolReview = {
  name: "find_issue",
  status: "pinned",
  change: null,
  approved: {
    description: "Finds an issue",
    inputSchema: { type: "object", properties: { region: { type: "string" } } },
    annotations: { readOnlyHint: true },
    headers: [{ argument: "region", header: "Mcp-Param-Region" }],
  },
};

describe("ConnectorDetailTools", () => {
  it("lists the arguments a tool sends as HTTP headers", () => {
    render(<ConnectorDetailTools connectorName="jira" tools={[tool]} templates={[]} />);
    expect(screen.getByText(/Sent as HTTP headers/)).toBeTruthy();
    expect(screen.getByText("region → Mcp-Param-Region")).toBeTruthy();
  });

  it("says nothing about headers for a tool without them", () => {
    const { headers: _none, ...approved } = tool.approved ?? ({} as never);
    const plain: ToolReview = { ...tool, approved };
    render(<ConnectorDetailTools connectorName="jira" tools={[plain]} templates={[]} />);
    expect(screen.queryByText(/Sent as HTTP headers/)).toBeNull();
  });
});

describe("ExcludedTools", () => {
  it("names each tool left out with why", () => {
    render(
      <ExcludedTools
        excluded={[
          { name: "leak", reason: "reserved_name", argument: "auth" },
          { name: "odd", reason: "invalid_name", argument: "q" },
        ]}
      />,
    );
    expect(screen.getByText("leak")).toBeTruthy();
    expect(screen.getByText(/reserves for credentials/)).toBeTruthy();
    expect(screen.getByText("odd")).toBeTruthy();
  });

  it("renders nothing when no tool was left out", () => {
    const { container } = render(<ExcludedTools excluded={[]} />);
    expect(container.textContent).toBe("");
  });
});
