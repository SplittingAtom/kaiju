import { describe, expect, it } from "vitest";
import {
  BUILTIN_TOOLS,
  HISTORICAL_POLICY_NAMES,
  POLICY_EVALUATION_ORDER,
  POLICY_REASON_CODES,
  acceptsAudience,
  approvalResolutionBodySchema,
  builtinToolDescriptor,
  connectorNameSchema,
  mcpServerSegment,
  parseMcpToolName,
  isOpenWorld,
  policyDecisionSchema,
  policyInputSchema,
  policyReasonSchema,
  riskFromAnnotations,
  sessionTokenClaimsSchema,
  toolRuleSchema,
  type PolicyInput,
  type SessionTokenClaims,
} from "./index.js";
import { EXAMPLE_IDS, createFakePolicyEngine } from "./testing/index.js";

const input: PolicyInput = policyInputSchema.parse({
  actor: { user_id: EXAMPLE_IDS.user, kind: "user" },
  team_id: EXAMPLE_IDS.team,
  agent: { agent_id: EXAMPLE_IDS.agent, version: 2 },
  run: { run_id: EXAMPLE_IDS.run, thread_id: EXAMPLE_IDS.thread, approval_mode: "ask-on-write" },
  tool: {
    name: "mcp__jira__create_issue",
    source: "mcp",
    connector_id: EXAMPLE_IDS.connector,
    risk: "write",
    open_world: true,
    scope: "external",
  },
  tool_call_id: "tc_9",
  input: { project: "OPS" },
  context: { enforcement_point: "sandbox", connector_exposure: "all" },
});

describe("policy contract", () => {
  it("follows the D29 evaluation order", () => {
    expect(POLICY_EVALUATION_ORDER).toEqual([
      "site_deny",
      "team_deny",
      "ask_rule",
      "risk_class",
      "approval_mode",
      "user_allow",
      "prompt",
    ]);
  });

  it("fills defaults and accepts the site default agent", () => {
    expect(input.agent.tools_allow).toEqual([]);
    // Dangerous mode (AC1) is off unless the server sets it from the run's agent version.
    expect(input.agent.dangerous_tools).toEqual([]);
    const defaultAgent = { ...input, agent: { ...input.agent, agent_id: null, version: null } };
    expect(policyInputSchema.safeParse(defaultAgent).success).toBe(true);
  });

  it.each([
    ["bypass approval mode", { ...input, run: { ...input.run, approval_mode: "bypass" } }],
    ["non-object input", { ...input, input: [1] }],
    ["unsafe integer input", { ...input, input: { id: 2 ** 53 } }],
    ["U+0000 in input", { ...input, input: { s: "a\u0000" } }],
    ["__proto__ in input", { ...input, input: JSON.parse('{"a":{"__proto__":{"x":1}}}') }],
    ["unknown enforcement point", { ...input, context: { enforcement_point: "browser" } }],
    ["missing tool_call_id", { ...input, tool_call_id: undefined }],
    ["non-uuid team", { ...input, team_id: "t1" }],
    ["MCP tool without exposure", { ...input, context: { enforcement_point: "sandbox" } }],
    [
      "MCP tool without connector id",
      { ...input, tool: { ...input.tool, connector_id: undefined } },
    ],
    [
      "sandbox-style annotations on the tool",
      { ...input, tool: { ...input.tool, annotations: {} } },
    ],
  ])("rejects input with %s", (_label, value) => {
    expect(policyInputSchema.safeParse(value).success).toBe(false);
  });

  it("validates decisions", () => {
    const reasons = [{ code: "risk_write", stage: "risk_class", message: "write" }];
    const ok = (v: unknown) => policyDecisionSchema.safeParse(v).success;
    expect(ok({ effect: "allow", risk: "read", reasons })).toBe(true);
    expect(
      ok({
        effect: "require_approval",
        risk: "write",
        reasons,
        expires_at: "2026-10-01T23:00:00Z",
      }),
    ).toBe(true);
    expect(ok({ effect: "require_approval", risk: "write", reasons })).toBe(false);
    expect(ok({ effect: "allow", risk: "read", reasons: [] })).toBe(false);
    expect(ok({ effect: "bypass", risk: "read", reasons })).toBe(false);
  });

  it("validates POST /v1/approvals/{id}: remember names a scope, never a client pattern", () => {
    const ok = (v: unknown) => approvalResolutionBodySchema.safeParse(v).success;
    expect(ok({ decision: "allow" })).toBe(true);
    expect(ok({ decision: "allow", remember: { tool_glob: "bash", scope: "today" } })).toBe(true);
    expect(
      ok({ decision: "allow", remember: { tool_glob: "bash", scope: "run", exact: true } }),
    ).toBe(true);
    // KOBE-289: the server derives "only this exact action" itself; expiries are server-computed.
    expect(
      ok({
        decision: "allow",
        remember: { tool_glob: "bash", scope: "day", arg_pattern: { "/command": "git status*" } },
      }),
    ).toBe(false);
    expect(ok({ decision: "allow", remember: { tool_glob: "bash", expires_in: 3600 } })).toBe(
      false,
    );
    expect(ok({ decision: "approve" })).toBe(false);
    expect(ok({ decision: "allow", remember: { tool_glob: "trailing\\", scope: "day" } })).toBe(
      false,
    );
  });

  it("validates tool rules", () => {
    const rule = {
      id: EXAMPLE_IDS.approval,
      scope: "team",
      scope_ref: EXAMPLE_IDS.team,
      effect: "deny",
      tool_glob: "bash",
    };
    expect(toolRuleSchema.safeParse(rule).success).toBe(true);
    expect(toolRuleSchema.safeParse({ ...rule, effect: "bypass" }).success).toBe(false);
  });
});

describe("server-side tool registry", () => {
  it("covers the Pi 1.0.0 built-ins and kaiju-tools", () => {
    expect(Object.keys(BUILTIN_TOOLS).sort()).toEqual(
      [
        "bash",
        "commit_project",
        "save_shared_files",
        "delete_shared_files",
        "codemode",
        "create_artifact",
        "edit",
        "editor_read",
        "editor_run",
        "find",
        "grep",
        "list_mcp_resource_templates",
        "list_mcp_resources",
        "ls",
        "powershell",
        "read",
        "propose_file_edit",
        "open_file",
        // KOBE-1167: ask the run's member.
        "ask_user",
        "run_python",
        "read_mcp_resource",
        "recall",
        "remember",
        "save_skill_draft",
        // KOBE-962: the agent skill draft tools.
        "read_skill_draft",
        "edit_skill_draft",
        "test_skill_draft",
        "run_skill_draft_eval",
        "suggest_cases",
        // KOBE-1034: the agent draft tools.
        "read_agent_draft",
        "edit_agent_draft",
        "edit_agent_scenarios",
        "test_agent_draft",
        "dry_run_agent_draft",
        "run_agent_scenarios",
        "run_agent_orbit",
        "read_agent_draft_usage",
        "compare_agent_models",
        "share_file",
        "show_memory_item",
        "tool_search",
        "update_artifact",
        "write",
      ].sort(),
    );
  });

  it("resolves built-ins and treats everything else as unknown", () => {
    expect(builtinToolDescriptor("bash")).toEqual({
      name: "bash",
      source: "pi",
      risk: "destructive",
      open_world: true,
      scope: "sandbox",
    });
    expect(builtinToolDescriptor("read")?.risk).toBe("read");
    expect(builtinToolDescriptor("mcp__jira__create_issue")).toBeUndefined();
    expect(builtinToolDescriptor("toString")).toBeUndefined();
    expect(builtinToolDescriptor("__proto__")).toBeUndefined();
  });

  it.each([
    [{}, "destructive", true],
    [{ readOnlyHint: true }, "read", true],
    [{ readOnlyHint: false, destructiveHint: false }, "write", true],
    [{ destructiveHint: true, openWorldHint: false }, "destructive", false],
    [{ readOnlyHint: true, destructiveHint: true }, "read", true],
  ] as const)("derives MCP risk from pinned annotations %j", (annotations, risk, openWorld) => {
    expect(riskFromAnnotations(annotations)).toBe(risk);
    expect(isOpenWorld(annotations)).toBe(openWorld);
  });
});

describe("MCP tool names", () => {
  it.each(["jira", "git-hub", "my_jira2", "a-b_c"])("accepts connector name %s", (name) => {
    expect(connectorNameSchema.safeParse(name).success).toBe(true);
  });

  it.each(["a__b", "_jira", "jira_", "-jira", "jira-", "a-_b", "Jira", "", "x".repeat(65)])(
    "rejects connector name %j",
    (name) => {
      expect(connectorNameSchema.safeParse(name).success).toBe(false);
    },
  );

  it("maps a connector name to Pi's tool-name segment", () => {
    expect(mcpServerSegment("git-hub")).toBe("git_hub");
  });

  it.each([
    ["mcp__jira__create_issue", { server_segment: "jira", tool_segment: "create_issue" }],
    ["mcp__git_hub__get__x", { server_segment: "git_hub", tool_segment: "get__x" }],
    ["mcp__jira___private", { server_segment: "jira", tool_segment: "_private" }],
    ["mcp__jira__", undefined],
    ["mcp____x", undefined],
    ["bash", undefined],
  ])("parses %s unambiguously", (name, expected) => {
    expect(parseMcpToolName(name)).toEqual(expected);
  });
});

describe("session token audience binding", () => {
  const claims: SessionTokenClaims = {
    iss: "kobe-server",
    aud: "kobe.mcp-proxy",
    sub: EXAMPLE_IDS.sandbox,
    team_id: EXAMPLE_IDS.team,
    user_id: EXAMPLE_IDS.user,
    iat: 1_000,
    exp: 2_000,
    jti: "0123456789abcdef",
  };

  it("accepts only its own audience, unexpired", () => {
    expect(sessionTokenClaimsSchema.parse(claims)).toEqual(claims);
    expect(acceptsAudience(claims, "kobe.mcp-proxy", 1_500)).toBe(true);
    expect(acceptsAudience(claims, "kobe.sandbox-wire", 1_500)).toBe(false);
    expect(acceptsAudience(claims, "kobe.mcp-proxy", 2_000)).toBe(false);
    expect(sessionTokenClaimsSchema.safeParse({ ...claims, aud: "*" }).success).toBe(false);
  });
});

describe("fake policy engine", () => {
  it("returns configured effects and fails closed for unknown tools", async () => {
    const engine = createFakePolicyEngine({ mcp__jira__create_issue: "require_approval" });
    expect((await engine.decide(input)).effect).toBe("require_approval");
    expect((await engine.decide({ ...input, tool: { ...input.tool, name: "bash" } })).effect).toBe(
      "deny",
    );
    expect(engine.calls).toHaveLength(2);
  });

  it("never asks in auto mode or for scheduled runs (D32 deny-don't-wait)", async () => {
    const engine = createFakePolicyEngine({ mcp__jira__create_issue: "require_approval" });
    const auto = await engine.decide({ ...input, run: { ...input.run, approval_mode: "auto" } });
    const scheduled = await engine.decide({
      ...input,
      actor: { ...input.actor, kind: "schedule" },
    });
    expect([auto.effect, scheduled.effect]).toEqual(["deny", "deny"]);
    expect(policyDecisionSchema.parse(auto)).toEqual(auto);
  });
});

describe("names recorded before the site rename (KOBE-256)", () => {
  it("still reads the install stage and rule codes; produces only the site ones", () => {
    for (const [old, now] of Object.entries(HISTORICAL_POLICY_NAMES)) {
      expect(POLICY_REASON_CODES).not.toContain(old);
      expect([...POLICY_REASON_CODES, ...POLICY_EVALUATION_ORDER]).toContain(now);
    }
    const stored = { code: "install_deny_rule", stage: "install_deny", message: "No." };
    expect(policyReasonSchema.parse(stored)).toEqual(stored);
    expect(
      policyReasonSchema.parse({ ...stored, code: "install_ask_rule", stage: "ask_rule" }),
    ).toBeTruthy();
    const rule = {
      id: EXAMPLE_IDS.approval,
      scope_ref: EXAMPLE_IDS.team,
      effect: "deny",
      tool_glob: "bash",
    };
    expect(toolRuleSchema.safeParse({ ...rule, scope: "site" }).success).toBe(true);
    expect(toolRuleSchema.safeParse({ ...rule, scope: "install" }).success).toBe(false);
  });
});

describe("contracts cleanup: reason codes and primary args", () => {
  it("has codes for server- and sandbox-side denials and team allow-listing", () => {
    for (const code of [
      "policy_error",
      "team_allow_rule",
      "not_available",
      "run_not_active",
      "not_a_member",
      "sandbox_policy_unavailable",
      "dangerous_mode",
    ]) {
      expect(POLICY_REASON_CODES).toContain(code);
    }
  });

  it("matches grep and find shorthands against where they search (/path)", () => {
    expect(BUILTIN_TOOLS.grep?.primary_arg).toBe("/path");
    expect(BUILTIN_TOOLS.find?.primary_arg).toBe("/path");
  });
});
