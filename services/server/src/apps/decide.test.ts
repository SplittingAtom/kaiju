import { afterAll, describe, expect, it } from "vitest";
import type { PinnedTool } from "@kaiju/db";
import type { TeamConnector } from "../mcp/catalog.js";
import type { PolicyRule, PolicyRuleSet } from "../policy/rules.js";
import { pinnedTool } from "../testing/mcp-fixtures.js";
import { appBridgeDecision, checkAppTool, grantRefusal, validateArguments } from "./decide.js";
import { createValidatorPool } from "./validate-pool.js";

const pool = createValidatorPool();
afterAll(() => pool.close());

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NOW = new Date("2026-10-19T12:00:00Z");
const read = pinnedTool("cat", { name: "preview_table", readOnly: true });
const write = pinnedTool("cat", { name: "drop_table", destructive: false });
const drifted = pinnedTool("cat", { name: "describe", readOnly: true, status: "drifted" });
const modelOnly = pinnedTool("cat", { name: "sql", readOnly: true, ui: { visibility: ["model"] } });
const appOnly = pinnedTool("cat", { name: "list_ns", readOnly: true, ui: { visibility: ["app"] } });

const connector = (
  tools: PinnedTool[],
  exposure: TeamConnector["exposure"] = "all",
  enabledTools: string[] = [],
): TeamConnector => ({
  id: ID,
  name: "cat",
  url: "https://cat.example/mcp",
  authKind: "api_key",
  exposure,
  enabledTools,
  tools,
});

describe("checkAppTool (spec §6 rule 1)", () => {
  const all = connector([read, write, drifted, modelOnly, appOnly]);
  it("allows a pinned, app-visible, exposed tool; a write tool goes on to the grant check", () => {
    expect(checkAppTool(all, "preview_table")).toEqual({ ok: true, tool: read });
    expect(checkAppTool(all, "list_ns")).toMatchObject({ ok: true });
    expect(checkAppTool(all, "drop_table")).toEqual({ ok: true, tool: write });
  });
  it("refuses unknown, drifted and not app-visible tools", () => {
    expect(checkAppTool(all, "other")).toEqual({ ok: false, reason: "tool_not_in_app" });
    expect(checkAppTool(all, "describe")).toEqual({ ok: false, reason: "tool_drifted" });
    expect(checkAppTool(all, "sql")).toEqual({ ok: false, reason: "tool_not_app_visible" });
  });
  it("a grant never widens exposure (KOBE-642 ac-5): read_only or an unticked custom tool", () => {
    expect(checkAppTool(connector([write], "read_only"), "drop_table")).toEqual({
      ok: false,
      reason: "connector_exposure",
    });
    expect(checkAppTool(connector([write], "custom", []), "drop_table")).toEqual({
      ok: false,
      reason: "connector_exposure",
    });
  });
});

describe("grantRefusal (KOBE-642 rule 2)", () => {
  it("refuses a write tool without a grant, and never needs one for a read-only tool", () => {
    expect(grantRefusal(write, false)).toBe("app_tool_not_granted");
    expect(grantRefusal(write, true)).toBeUndefined();
    expect(grantRefusal(read, false)).toBeUndefined();
    const unannotated = { ...write, annotations: {} };
    expect(grantRefusal(unannotated, false)).toBe("app_tool_not_granted");
  });
  it("applies the team's exposure: custom needs the tool ticked", () => {
    const custom = connector([read, appOnly], "custom", [appOnly.pi_name]);
    expect(checkAppTool(custom, "preview_table")).toEqual({
      ok: false,
      reason: "connector_exposure",
    });
    expect(checkAppTool(custom, "list_ns")).toMatchObject({ ok: true });
  });
});

describe("validateArguments (rule 3)", () => {
  const tool = {
    ...read,
    input_schema: {
      type: "object",
      properties: { table: { type: "string" } },
      required: ["table"],
      additionalProperties: false,
    },
  };
  it("validates against the pinned JSON Schema", async () => {
    expect(await validateArguments(pool, tool, { table: "t" }, "u1")).toBe("valid");
    expect(await validateArguments(pool, tool, {}, "u1")).toBe("invalid");
    expect(await validateArguments(pool, tool, { table: 1 }, "u1")).toBe("invalid");
    expect(await validateArguments(pool, tool, { table: "t", x: 1 }, "u1")).toBe("invalid");
  });
  it("refuses more than 64 KiB of arguments", async () => {
    const open = { ...read, input_schema: { type: "object" } };
    expect(await validateArguments(pool, open, { x: "y".repeat(64 * 1024) }, "u1")).toBe("invalid");
  });
});

describe("appBridgeDecision (MA5)", () => {
  const rule = (over: Partial<PolicyRule>): PolicyRule =>
    ({
      id: "r1",
      scope: "team",
      effect: "deny",
      tool_glob: "mcp__cat__*",
      ...over,
    }) as PolicyRule;
  const rules = (r: Partial<PolicyRuleSet>): PolicyRuleSet => ({
    site: [],
    team: [],
    user: [],
    ...r,
  });
  const decide = (tool: PinnedTool, set: PolicyRuleSet) =>
    appBridgeDecision(ID, tool, { table: "t" }, set, NOW);

  it("a deny on the sandbox folder's old name meets the arguments under the new one (KOBE-827)", () => {
    const deny = rule({ arg_pattern: { "/table": "*/.kobe/*" } });
    const args = { table: "/workspace/.kaiju/x" };
    expect(appBridgeDecision(ID, read, args, rules({ team: [deny] }), NOW)).toMatchObject({
      allowed: false,
      reason: "team_deny_rule",
    });
    expect(appBridgeDecision(ID, read, { table: "t" }, rules({ team: [deny] }), NOW)).toEqual({
      allowed: true,
    });
  });
  it("allows a read tool with no rules", () => {
    expect(decide(read, rules({}))).toEqual({ allowed: true });
  });
  it("denies on a site or team deny rule, and on an ask rule (never prompts)", () => {
    expect(decide(read, rules({ site: [rule({ scope: "site" })] }))).toMatchObject({
      allowed: false,
      reason: "site_deny_rule",
    });
    expect(decide(read, rules({ team: [rule({})] }))).toMatchObject({
      allowed: false,
      reason: "team_deny_rule",
    });
    expect(decide(read, rules({ team: [rule({ effect: "ask" })] }))).toEqual({
      allowed: false,
      reason: "app_no_prompt",
    });
  });
  it("denies anything that is not read, and a user allow rule never widens (ac-4)", () => {
    const allowAll = rule({ scope: "user", effect: "allow", tool_glob: write.pi_name });
    expect(decide(write, rules({ user: [allowAll] }))).toEqual({
      allowed: false,
      reason: "app_read_only",
    });
    const teamAllow = rule({ effect: "allow", tool_glob: write.pi_name });
    expect(decide(write, rules({ team: [teamAllow] }))).toMatchObject({ allowed: false });
  });
  it("allows a granted write tool, but deny and ask rules still win (KOBE-642 ac-4)", () => {
    const granted = (set: PolicyRuleSet) =>
      appBridgeDecision(ID, write, { table: "t" }, set, NOW, true);
    expect(granted(rules({}))).toEqual({ allowed: true });
    expect(granted(rules({ site: [rule({ scope: "site" })] }))).toMatchObject({
      reason: "site_deny_rule",
    });
    expect(granted(rules({ team: [rule({})] }))).toMatchObject({ reason: "team_deny_rule" });
    expect(granted(rules({ team: [rule({ effect: "ask" })] }))).toMatchObject({
      reason: "app_no_prompt",
    });
    const userDeny = rule({ scope: "user" });
    expect(granted(rules({ user: [userDeny] }))).toEqual({ allowed: true });
  });
});
