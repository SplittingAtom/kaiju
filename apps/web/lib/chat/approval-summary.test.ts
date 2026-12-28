import { describe, expect, it } from "vitest";
import type { KaijuEventPayload } from "@kaiju/protocol";
import { SUMMARY_MAX_CHARS, approvalVariant, summaryRows } from "./approval-summary";

type Requested = KaijuEventPayload<"approval.requested">;

const base: Requested = {
  approval_id: "00000000-0000-4000-8000-000900000001",
  tool_call_id: "tc1",
  tool: "mcp__jira__delete_issue",
  input: { key: "OPS-1" },
  risk: "destructive",
  reasons: [{ code: "risk_destructive", stage: "risk_class", message: "Deletes." }],
  expires_at: "2026-12-25T12:00:00.000Z",
};

const admin = { scope: "team" as const, scope_label: "Team R", summary: "Change" };

describe("approvalVariant (AC-3)", () => {
  it("is destructive for a connector tool the server classes destructive", () => {
    expect(approvalVariant(base)).toBe("destructive");
    expect(approvalVariant({ ...base, risk: "write" })).toBe("default");
  });

  it("keeps built-in shell tools default: the policy has no per-command danger class", () => {
    expect(approvalVariant({ ...base, tool: "bash", input: { command: "rm -rf /" } })).toBe(
      "default",
    );
  });

  it.each([
    ["mcp__kaiju__team_members_remove", "destructive"],
    ["mcp__kaiju__team_invites_revoke", "destructive"],
    ["mcp__kaiju__team_egress_disable", "destructive"],
    ["mcp__kaiju__team_members_set_role", "default"],
    ["mcp__kaiju__team_egress_enable", "default"],
  ] as const)("a Kaiju admin change %s is %s", (tool, want) => {
    expect(approvalVariant({ ...base, tool, risk: "write", admin })).toBe(want);
  });

  it("git writes (no force-push or branch delete exists) stay default", () => {
    const git = {
      action: "create_branch",
      provider: "github",
      host: "github.com",
      organization: "o",
      repository: "r",
      connection_name: "c",
      branch: "b",
      from: "main",
    } as unknown as NonNullable<Requested["git"]>;
    expect(approvalVariant({ ...base, tool: "mcp__git__x", git })).toBe("default");
  });
});

describe("summaryRows (AC-2)", () => {
  it("lists top-level arguments in order, hidden characters escaped, newlines kept as line breaks", () => {
    expect(
      summaryRows({ path: "a\u202eb", n: 2, ok: true, tags: ["x"], body: "one\ntwo" }),
    ).toEqual([
      { key: "path", value: "a\\u202eb" },
      { key: "n", value: "2" },
      { key: "ok", value: "true" },
      { key: "tags", value: '["x"]' },
      // KOBE-1151: a newline shows as a line break, never as the text \u000a.
      { key: "body", value: "one\ntwo" },
    ]);
  });

  it("still escapes a carriage return and a newline in a key (KOBE-1151)", () => {
    expect(summaryRows({ "a\nb": "x\r\ny" })).toEqual([{ key: "a\\u000ab", value: "x\\u000d\ny" }]);
  });

  it("cuts long values and says how many arguments are left for the exact input", () => {
    const rows = summaryRows({
      a: "x".repeat(SUMMARY_MAX_CHARS + 5),
      b: 1,
      c: 1,
      d: 1,
      e: 1,
      f: 1,
      g: 1,
    });
    expect(rows[0]?.value).toBe(`${"x".repeat(SUMMARY_MAX_CHARS)}…`);
    expect(rows.at(-1)).toEqual({ key: "More", value: "1 more in the input below" });
  });

  it("has nothing to summarise for a non-object input", () => {
    expect(summaryRows(null)).toEqual([]);
    expect(summaryRows([1])).toEqual([]);
  });
});
