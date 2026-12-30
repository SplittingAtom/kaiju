import { describe, expect, it } from "vitest";
import { ALLOWED_MAX, AllowedArtifactCalls, inputHash, isSingleUseTool } from "./allowed.js";

const input = { kind: "markdown", title: "T", content: "x" };

describe("AllowedArtifactCalls (D-3)", () => {
  it("accepts only the recorded tool, run, call id and canonical input", () => {
    const calls = new AllowedArtifactCalls();
    calls.record("run", "call", "create_artifact", input);
    expect(calls.check("run", "call", "create_artifact", input)).toBe("ok");
    // Key order is irrelevant (canonical JSON); values are not.
    expect(
      calls.check("run", "call", "create_artifact", { content: "x", title: "T", kind: "markdown" }),
    ).toBe("ok");
    expect(calls.check("run", "call", "create_artifact", { ...input, content: "y" })).toBe(
      "input_mismatch",
    );
    expect(calls.check("run", "call", "update_artifact", input)).toBe("not_allowed");
    expect(calls.check("run", "other", "create_artifact", input)).toBe("not_allowed");
    expect(calls.check("run2", "call", "create_artifact", input)).toBe("not_allowed");
  });

  it("keeps the first allowed input of a call, ignores other tools and uncanonical input", () => {
    const calls = new AllowedArtifactCalls();
    calls.record("run", "call", "create_artifact", input);
    calls.record("run", "call", "create_artifact", { ...input, content: "y" });
    expect(calls.check("run", "call", "create_artifact", input)).toBe("ok");
    calls.record("run", "bash-call", "bash", { command: "ls" });
    expect(calls.check("run", "bash-call", "bash", { command: "ls" })).toBe("not_allowed");
    calls.record("run", "bad", "create_artifact", { n: Number.NaN });
    expect(calls.check("run", "bad", "create_artifact", { n: Number.NaN })).toBe("not_allowed");
    expect(inputHash({ n: Number.NaN })).toBeUndefined();
  });

  it("KOBE-1094: an allowance recorded as already used is replayed, never taken", () => {
    const calls = new AllowedArtifactCalls();
    calls.record("run", "call", "save_skill_draft", { folder: "a" }, { used: true });
    expect(calls.consume("run", "call", "save_skill_draft", { folder: "a" })).toBe("replayed");
    expect(calls.consume("run", "call", "save_skill_draft", { folder: "b" })).toBe(
      "input_mismatch",
    );
    expect(isSingleUseTool("save_skill_draft")).toBe(true);
    expect(isSingleUseTool("commit_project")).toBe(true);
    expect(isSingleUseTool("create_artifact")).toBe(false);
    expect(isSingleUseTool("remember")).toBe(false);
    expect(isSingleUseTool("bash")).toBe(false);
  });

  it("is bounded: the oldest entry is evicted and then fails closed", () => {
    const calls = new AllowedArtifactCalls();
    for (let i = 0; i <= ALLOWED_MAX; i++) calls.record("run", `c${i}`, "create_artifact", input);
    expect(calls.check("run", "c0", "create_artifact", input)).toBe("not_allowed");
    expect(calls.check("run", `c${ALLOWED_MAX}`, "create_artifact", input)).toBe("ok");
  });

  it("consume() makes an allowance single use; check() stays reusable", () => {
    const calls = new AllowedArtifactCalls();
    const input = { query: " a b " };
    calls.record("r", "c1", "recall", input);
    expect(calls.consume("r", "c1", "recall", { query: "other" })).toBe("input_mismatch");
    expect(calls.consume("r", "c1", "recall", input)).toBe("ok");
    expect(calls.consume("r", "c1", "recall", input)).toBe("replayed");
    expect(calls.consume("r", "never", "recall", input)).toBe("not_allowed");
    calls.record("r", "c2", "share_file", { path: "a" });
    expect(calls.check("r", "c2", "share_file", { path: "a" })).toBe("ok");
    expect(calls.check("r", "c2", "share_file", { path: "a" })).toBe("ok");
  });

  it("release() gives a consumed allowance back, once, for a call that never ran (KOBE-946)", () => {
    const calls = new AllowedArtifactCalls();
    const input = { path: "a.md" };
    calls.record("r", "c1", "propose_file_edit", input);
    expect(calls.consume("r", "c1", "propose_file_edit", input)).toBe("ok");
    calls.release("r", "c1");
    expect(calls.consume("r", "c1", "propose_file_edit", input)).toBe("ok");
    expect(calls.consume("r", "c1", "propose_file_edit", input)).toBe("replayed");
    // An unknown call stays unknown: release never creates an allowance.
    calls.release("r", "never");
    expect(calls.consume("r", "never", "propose_file_edit", input)).toBe("not_allowed");
  });
});

describe("ruleAllowed (KOBE-579, commit_project)", () => {
  const commit = { message: "m" };

  it("is true only for a call recorded with the rule mark", () => {
    const calls = new AllowedArtifactCalls();
    calls.record("run", "rule", "commit_project", commit, { ruleAllowed: true });
    calls.record("run", "deferred", "commit_project", commit, { ruleAllowed: false });
    calls.record("run", "plain", "commit_project", commit);
    expect(calls.ruleAllowed("run", "rule")).toBe(true);
    expect(calls.ruleAllowed("run", "deferred")).toBe(false);
    expect(calls.ruleAllowed("run", "plain")).toBe(false);
    expect(calls.ruleAllowed("run", "unknown")).toBe(false);
  });

  it("fails closed once the entry is evicted from the capped set", () => {
    const calls = new AllowedArtifactCalls();
    calls.record("run", "first", "commit_project", commit, { ruleAllowed: true });
    for (let i = 0; i < ALLOWED_MAX; i++) {
      calls.record("run", `c${i}`, "commit_project", commit, { ruleAllowed: true });
    }
    expect(calls.ruleAllowed("run", "first")).toBe(false);
    expect(calls.check("run", "first", "commit_project", commit)).toBe("not_allowed");
  });
});

describe("ask_user allowances (KOBE-1169)", () => {
  const asked = { questions: [{ id: "go", prompt: "Go ahead?", kind: "yes_no" }] };
  it("hash the input as its frame decodes it (defaults applied), and stay reusable", () => {
    const calls = new AllowedArtifactCalls();
    calls.record("run", "call", "ask_user", asked);
    const decoded = {
      questions: [{ id: "go", prompt: "Go ahead?", kind: "yes_no", required: true }],
    };
    expect(calls.check("run", "call", "ask_user", decoded)).toBe("ok");
    expect(calls.check("run", "call", "ask_user", asked)).toBe("input_mismatch");
    expect(isSingleUseTool("ask_user")).toBe(false);
  });
});
