import { describe, expect, it } from "vitest";
import { parseToolsSnapshot } from "./snapshot.js";

const tool = {
  name: "create_issue",
  pi_name: "mcp__jira__create_issue",
  description: "Create an issue",
  input_schema: { type: "object", properties: { title: { type: "string" } } },
  annotations: { destructiveHint: false },
  sha256: "a".repeat(64),
  status: "pinned",
};

describe("parseToolsSnapshot", () => {
  it("keeps tools that parse and fills defaults", () => {
    const [parsed] = parseToolsSnapshot([
      { ...tool, description: undefined, annotations: undefined },
    ]);
    expect(parsed).toMatchObject({ name: "create_issue", description: "", annotations: {} });
  });

  it("drops entries that do not parse (fail closed), keeping the rest", () => {
    const tools = parseToolsSnapshot([
      tool,
      { ...tool, name: "has space" },
      { ...tool, pi_name: "create_issue" },
      { ...tool, sha256: "nothex" },
      { ...tool, status: "approved" },
      { ...tool, input_schema: "not an object" },
      null,
      "junk",
    ]);
    expect(tools.map((t) => t.name)).toEqual(["create_issue"]);
  });

  it("returns nothing for a snapshot that is not an array", () => {
    expect(parseToolsSnapshot({ tools: [tool] })).toEqual([]);
    expect(parseToolsSnapshot(null)).toEqual([]);
  });

  it("drops unknown annotation keys instead of passing them on", () => {
    const [parsed] = parseToolsSnapshot([{ ...tool, annotations: { readOnlyHint: true, x: 1 } }]);
    expect(parsed?.annotations).toEqual({ readOnlyHint: true });
  });

  it("drops every tool whose Pi name or upstream name is not unique (review L2)", () => {
    const tools = parseToolsSnapshot([
      tool,
      { ...tool, name: "get-x", pi_name: "mcp__jira__get_x" },
      { ...tool, name: "get_x", pi_name: "mcp__jira__get_x" },
      { ...tool, name: "get.x", pi_name: "mcp__jira__get_x" },
      { ...tool, name: "dup", pi_name: "mcp__jira__dup_a" },
      { ...tool, name: "dup", pi_name: "mcp__jira__dup_b" },
    ]);
    expect(tools.map((t) => t.name)).toEqual(["create_issue"]);
  });

  it("drops a tool whose x-mcp-header declarations are invalid, approved or proposed (KOBE-1013)", () => {
    const bad = { type: "object", properties: { a: { type: "string", "x-mcp-header": "Cookie" } } };
    const good = {
      type: "object",
      properties: { a: { type: "string", "x-mcp-header": "Region" } },
    };
    const tools = parseToolsSnapshot([
      { ...tool, name: "headers_ok", pi_name: "mcp__jira__headers_ok", input_schema: good },
      { ...tool, name: "headers_bad", pi_name: "mcp__jira__headers_bad", input_schema: bad },
      {
        ...tool,
        name: "proposal_bad",
        pi_name: "mcp__jira__proposal_bad",
        status: "drifted",
        proposed: { input_schema: bad, sha256: "b".repeat(64) },
      },
    ]);
    expect(tools.map((t) => t.name)).toEqual(["headers_ok"]);
  });
});
