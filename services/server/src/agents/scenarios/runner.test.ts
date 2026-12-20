import { describe, expect, it } from "vitest";
import { excerpt, toolCallsOf } from "./runner.js";

const ev = (
  type: string,
  id: string,
  tool: string,
  extra: { is_error?: boolean; code?: string } = {},
) => ({
  type,
  tool_call_id: id,
  tool,
  is_error: extra.is_error ?? null,
  code: extra.code ?? null,
});

describe("toolCallsOf (KOBE-1032)", () => {
  it("lists each call once, in call order, with its outcome and never its input", () => {
    const calls = toolCallsOf([
      ev("tool.call", "a", "read"),
      ev("tool.result", "a", "read", { is_error: false }),
      ev("tool.call", "b", "mcp__jira__create_issue"),
      ev("policy.denied", "b", "mcp__jira__create_issue", { code: "scenario_connector_write" }),
      ev("policy.denied", "c", "remember", { code: "eval_run_isolated" }),
      ev("tool.call", "d", "bash"),
      ev("tool.result", "d", "bash", { is_error: true }),
    ]);
    expect(calls).toEqual([
      { tool: "read", outcome: "allowed", isError: false },
      { tool: "mcp__jira__create_issue", outcome: "skipped", reason: "scenario_connector_write" },
      { tool: "remember", outcome: "denied", reason: "eval_run_isolated" },
      { tool: "bash", outcome: "allowed", isError: true },
    ]);
  });

  it("keeps at most 50 calls", () => {
    const many = Array.from({ length: 60 }, (_, i) => ev("tool.call", `t${i}`, "read"));
    expect(toolCallsOf(many)).toHaveLength(50);
  });
});

describe("excerpt", () => {
  it("cuts at a character boundary within the byte limit", () => {
    expect(excerpt("hello", 10)).toBe("hello");
    const cut = excerpt("ééééé", 5);
    expect(Buffer.byteLength(cut, "utf8")).toBeLessThanOrEqual(5);
    expect(cut).toBe("éé");
  });
});
