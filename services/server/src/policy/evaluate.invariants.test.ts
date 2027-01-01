import { describe, expect, it } from "vitest";
import {
  ALWAYS_ASK_TOOLS,
  APPROVAL_MODES,
  BUILTIN_TOOLS,
  type ToolDescriptor,
} from "@kaiju/protocol";
import {
  builtin,
  ENABLED_ALL,
  mcpTool,
  NOW,
  policyInput,
  rule,
  ruleSet,
  SAMPLE_INPUTS,
} from "../testing/policy-fixtures.js";
import { evaluatePolicy } from "./evaluate.js";
import type { PolicyRule } from "./rules.js";
import { DEFAULT_POLICY_SETTINGS } from "./settings.js";
import { run, jiraCreate, jiraSearch, PROMPT_SANDBOX } from "./evaluate.test-helpers.js";

/** One scoped allow rule per known tool (blanket `*` allow rules are not allowed). */
function allowEverything(scope: "team" | "user"): PolicyRule[] {
  return [
    ...Object.keys(BUILTIN_TOOLS).map((name) => rule(scope, "allow", name)),
    rule(scope, "allow", "mcp__jira__create_issue"),
    rule(scope, "allow", "mcp__jira__search"),
    rule(scope, "allow", "mcp__fs__delete"),
  ];
}

describe("evaluatePolicy: invariants over every combination", () => {
  const tools: ToolDescriptor[] = [
    ...Object.keys(BUILTIN_TOOLS).map((n) => builtin(n)),
    jiraCreate,
    jiraSearch,
    mcpTool("mcp__fs__delete", "destructive"),
  ];
  const ruleSets: PolicyRule[][] = [
    [],
    [rule("site", "ask", "*")],
    [rule("team", "ask", "*")],
    allowEverything("user"),
    [...allowEverything("team"), rule("team", "ask", "mcp__*")],
    [rule("site", "deny", "bash"), ...allowEverything("user")],
  ];
  const combos = APPROVAL_MODES.flatMap((mode) =>
    (["user", "schedule"] as const).flatMap((kind) =>
      [DEFAULT_POLICY_SETTINGS, PROMPT_SANDBOX].flatMap((settings) =>
        ruleSets.flatMap((rules) => tools.map((tool) => ({ mode, kind, settings, rules, tool }))),
      ),
    ),
  );

  it(`auto mode and scheduled runs never return require_approval (${combos.length} combinations)`, () => {
    for (const c of combos) {
      const decision = run({
        tool: c.tool,
        options: { mode: c.mode, kind: c.kind },
        rules: c.rules,
        settings: c.settings,
      });
      if (c.mode === "auto" || c.kind === "schedule") {
        expect(decision.effect, `${c.mode}/${c.kind}/${c.tool.name}`).not.toBe("require_approval");
      }
    }
  });

  it("a tool that asks every time is never allowed, by any rule, mode or Dangerous agent (KOBE-1211)", () => {
    const always = combos.filter((c) => ALWAYS_ASK_TOOLS.includes(c.tool.name));
    expect(always.length).toBeGreaterThan(0);
    for (const c of always) {
      for (const rules of [c.rules, allowEverything("team"), allowEverything("user")]) {
        const { effect } = run({
          tool: c.tool,
          options: { mode: c.mode, kind: c.kind, dangerous: [c.tool.name] },
          rules,
          settings: c.settings,
        });
        const unattended = c.mode === "auto" || c.kind === "schedule";
        expect(effect, `${c.mode}/${c.kind}/${c.tool.name}`).toBe(
          unattended ? "deny" : "require_approval",
        );
      }
    }
  });

  it("saving shared files: never without asking in a scheduled run or ask-all (KOBE-1212)", () => {
    const id = "5b1c0f52-8f6e-4a34-9d57-3a6e0c1f2b44";
    const SAVE = "save_shared_files";
    const everyAllow = (place: string) => [
      rule("team", "allow", SAVE, { arg_pattern: { "/place/id": place } }),
      rule("team", "allow", SAVE, { arg_pattern: { "/place/kind": "folder" } }),
      rule("user", "allow", SAVE, { arg_pattern: { "/place/id": place } }),
    ];
    const decide = (
      mode: (typeof APPROVAL_MODES)[number],
      kind: "user" | "schedule",
      rules: PolicyRule[],
      place: { kind: "folder" | "project"; id: string } | undefined,
      startedBy: "member" | "schedule" | "server" | undefined = "member",
    ) => {
      const input = policyInput(builtin(SAVE), SAMPLE_INPUTS[SAVE], {
        mode,
        kind,
        dangerous: [SAVE],
      });
      return evaluatePolicy({
        input: {
          ...input,
          run: { ...input.run, ...(startedBy ? { started_by: startedBy } : {}) },
          context: { ...input.context, ...(place ? { place } : {}) },
        },
        tool: builtin(SAVE),
        rules: ruleSet(rules),
        connector: undefined,
        settings: DEFAULT_POLICY_SETTINGS,
        now: NOW,
      }).effect;
    };
    const folder = { kind: "folder", id } as const;
    for (const mode of APPROVAL_MODES) {
      expect(decide(mode, "schedule", everyAllow(id), folder), mode).toBe("deny");
    }
    expect(decide("ask-all", "user", everyAllow(id), folder)).toBe("require_approval");
    expect(decide("ask-on-write", "user", everyAllow(id), folder)).toBe("allow");
    expect(decide("auto", "user", everyAllow(id), folder)).toBe("allow");
    // A run that no message of the member started uses no rule; one that goes back to a schedule can't
    // ask either. Unknown is never the member.
    for (const by of ["server", undefined] as const) {
      expect(decide("ask-on-write", "user", everyAllow(id), folder, by)).toBe("require_approval");
      expect(decide("auto", "user", everyAllow(id), folder, by)).toBe("deny");
    }
    for (const mode of APPROVAL_MODES) {
      expect(decide(mode, "user", everyAllow(id), folder, "schedule"), mode).toBe("deny");
    }
    // Without a place the server found, or for another one, no rule counts.
    const [named, , mine] = everyAllow("6b1c0f52-8f6e-4a34-9d57-3a6e0c1f2b44");
    const others = [named, mine].filter((r) => r !== undefined);
    expect(decide("auto", "user", everyAllow(id), undefined)).toBe("deny");
    expect(decide("auto", "user", others, folder)).toBe("deny");
    expect(decide("ask-on-write", "user", others, folder)).toBe("require_approval");
    for (const scope of ["site", "team"] as const) {
      const denied = [...everyAllow(id), rule(scope, "deny", SAVE)];
      expect(decide("auto", "user", denied, folder)).toBe("deny");
      const asked = [...everyAllow(id), rule(scope, "ask", SAVE)];
      expect(decide("ask-on-write", "user", asked, folder)).toBe("require_approval");
      expect(decide("auto", "user", asked, folder)).toBe("deny");
    }
  });

  it("a site deny always denies, whatever else applies", () => {
    for (const c of combos) {
      const decision = run({
        tool: c.tool,
        options: { mode: c.mode, kind: c.kind },
        rules: [...c.rules, rule("site", "deny", "*")],
        settings: c.settings,
      });
      expect(decision.effect).toBe("deny");
      expect(decision.reasons[0]?.code).toBe("site_deny_rule");
    }
  });

  it("an ask rule never yields allow, whatever allow rules exist", () => {
    for (const c of combos) {
      const decision = run({
        tool: c.tool,
        options: { mode: c.mode, kind: c.kind },
        rules: [...c.rules, rule("team", "ask", "*"), ...allowEverything("user")],
        settings: c.settings,
      });
      expect(decision.effect).not.toBe("allow");
    }
  });

  it("a team allow rule never lifts a prompt in an interactive run (D6)", () => {
    for (const c of combos.filter((x) => x.mode !== "auto" && x.kind === "user")) {
      const args = { tool: c.tool, options: { mode: c.mode, kind: c.kind }, settings: c.settings };
      const without = run({ ...args, rules: [] });
      const withTeamAllow = run({ ...args, rules: allowEverything("team") });
      expect(withTeamAllow.effect, `${c.mode}/${c.tool.name}`).toBe(without.effect);
    }
  });

  it("in ask-all, only a user allow rule turns a prompt into allow", () => {
    for (const c of combos.filter((x) => x.mode === "ask-all" && x.kind === "user")) {
      const rules = c.rules.filter((r) => r.scope !== "user");
      const decision = run({
        tool: c.tool,
        options: { mode: "ask-all" },
        rules,
        settings: c.settings,
      });
      expect(decision.effect, c.tool.name).not.toBe("allow");
    }
  });

  it("in auto and scheduled runs, non-read tools run only when allow-listed", () => {
    for (const c of combos.filter((x) => x.mode === "auto" || x.kind === "schedule")) {
      const decision = run({
        tool: c.tool,
        options: { mode: c.mode, kind: c.kind },
        rules: c.rules,
        settings: c.settings,
      });
      if (decision.effect === "allow" && c.tool.risk !== "read") {
        expect(["user_allow_rule", "team_allow_rule"], c.tool.name).toContain(
          decision.reasons[0]?.code,
        );
      }
    }
  });

  it("is deterministic: the same call decides the same way", () => {
    for (const c of combos.slice(0, 200)) {
      const args = {
        tool: c.tool,
        options: { mode: c.mode, kind: c.kind },
        rules: c.rules,
        settings: c.settings,
      };
      expect(run(args)).toEqual(run(args));
    }
  });

  it("decides fast: 1,000 rules × 1,000 calls", () => {
    const many = Array.from({ length: 1000 }, (_, i) =>
      rule(i % 2 === 0 ? "team" : "user", i % 2 === 0 ? "deny" : "allow", `mcp__svc${i}__x`, {
        arg_pattern: { "/a/b": `*${i}*` },
      }),
    );
    const rules = ruleSet(many);
    // Five batches of 200 calls (1,000 in all); judge the fastest batch. A load spike (parallel
    // verify on an 8 GB VM) slows some batches, but cannot slow all of them, so the minimum
    // measures the evaluator and not the machine (KOBE-655).
    const batchMs: number[] = [];
    for (let batch = 0; batch < 5; batch += 1) {
      const start = performance.now();
      for (let i = 0; i < 200; i += 1) {
        evaluatePolicy({
          input: policyInput(jiraCreate, { a: { b: `value-${batch * 200 + i}` } }),
          tool: jiraCreate,
          rules,
          connector: ENABLED_ALL,
          settings: DEFAULT_POLICY_SETTINGS,
          now: NOW,
        });
      }
      batchMs.push((performance.now() - start) / 200);
    }
    // Generous for shared CI runners; locally this is well under 1 ms.
    expect(Math.min(...batchMs)).toBeLessThan(10);
    // The budget above allows up to 10 s; vitest's default 5 s timeout would cut it short.
  }, 30_000);
});
