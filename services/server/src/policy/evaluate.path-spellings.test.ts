import { describe, expect, it } from "vitest";
import type { JsonObject } from "@kaiju/protocol";
import { builtin, rule } from "../testing/policy-fixtures.js";
import { run } from "./evaluate.test-helpers.js";

/**
 * KOBE-1142 (Chris 2026-12-27): Pi 1.11's file tools open another spelling of a path when the
 * written one names nothing (curly apostrophe, NFD accents, a narrow no-break space before AM/PM).
 * Path rules therefore match every spelling: a rule naming either spelling matches a call using
 * either, for deny, ask and allow rules and agent tool lists alike.
 */
const CURLY = "/workspace/Capture d\u2019\u00e9cran.png";
const PLAIN = "Capture d'\u00e9cran.png";
const NFD = "Capture d'e\u0301cran.png";
const SHOT_RULE = "/workspace/Shot 1.02\u202fPM.png";
const SHOT_CALL = "Shot 1.02 PM.png";

const edit = builtin("edit");
const editInput = (path: string): JsonObject => ({ path, edits: [{ oldText: "a", newText: "b" }] });
const deny = (glob: string) => rule("team", "deny", "edit", { arg_pattern: { "/path": glob } });

describe("path rules match every spelling Pi 1.11 opens", () => {
  it("a deny rule naming the curly spelling refuses a call typing the plain one", () => {
    const decision = run({ tool: edit, input: editInput(PLAIN), rules: [deny(CURLY)] });
    expect(decision.effect).toBe("deny");
    expect(decision.reasons[0]?.code).toBe("team_deny_rule");
  });

  it("a deny rule naming the plain spelling refuses a call typing the curly one", () => {
    const decision = run({
      tool: edit,
      input: editInput("Capture d\u2019\u00e9cran.png"),
      rules: [deny(`/workspace/${PLAIN}`)],
    });
    expect(decision.effect).toBe("deny");
  });

  it("NFC and NFD accents, and the narrow space before AM/PM, match either way", () => {
    for (const [glob, path] of [
      [`/workspace/${PLAIN}`, NFD],
      [`/workspace/${NFD}`, PLAIN],
      [SHOT_RULE, SHOT_CALL],
      ["/workspace/Shot*PM.png", SHOT_CALL],
    ] as const) {
      const decision = run({ tool: edit, input: editInput(path), rules: [deny(glob)] });
      expect(decision.effect, `${glob} vs ${path}`).toBe("deny");
    }
  });

  it("a rule with a leading @ before an absolute path matches that path", () => {
    const decision = run({
      tool: edit,
      input: editInput("/workspace/secret.md"),
      rules: [deny("@/workspace/secret.md")],
    });
    expect(decision.effect).toBe("deny");
  });

  it("other spellings still do not match, and non-path arguments are compared exactly", () => {
    const other = run({
      tool: edit,
      input: editInput("Capture d-\u00e9cran.png"),
      rules: [deny(CURLY)],
    });
    expect(other.effect).not.toBe("deny");
    const bash = builtin("bash");
    const cmd = run({
      tool: bash,
      input: { command: "cat d'x" },
      rules: [rule("team", "deny", "bash", { arg_pattern: { "/command": "cat d\u2019x" } })],
    });
    expect(cmd.effect).not.toBe("deny");
  });

  it("an agent's tools.deny entry with a path matches either spelling", () => {
    const decision = run({
      tool: edit,
      input: editInput(PLAIN),
      options: { toolsDeny: [`edit:${CURLY}`] },
    });
    expect(decision.effect).toBe("deny");
    expect(decision.reasons[0]?.code).toBe("agent_tool_deny");
  });

  it("an allow rule naming one spelling allows the other", () => {
    const allow = rule("user", "allow", "edit", { arg_pattern: { "/path": CURLY } });
    const decide = (path: string, rules = [allow]) =>
      run({ tool: edit, input: editInput(path), rules, options: { mode: "ask-all" } });
    const exact = decide("Capture d\u2019\u00e9cran.png");
    expect(decide("Capture d\u2019\u00e9cran.png", []).effect).not.toBe(exact.effect);
    expect(decide(PLAIN)).toEqual(exact);
  });

  it("still refuses @, ~ and special-space call paths before any rule", () => {
    for (const path of ["@x.md", "~/x.md", "a\u202fb.md", "a\u3000b.md"]) {
      const decision = run({ tool: edit, input: editInput(path) });
      expect(decision.effect, path).toBe("deny");
    }
  });
});
