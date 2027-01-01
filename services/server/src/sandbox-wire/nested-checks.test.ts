import type { PiEventFrame, PolicyCheckFrame } from "@kaiju/protocol/sandbox-wire";
import { describe, expect, it } from "vitest";
import { ENDED_CALLS_MAX, NestedChecks } from "./nested-checks.js";

const check = (over: Partial<PolicyCheckFrame>): PolicyCheckFrame =>
  ({
    v: 1,
    type: "policy.check",
    request_id: "pc_1",
    run_id: "run",
    thread_id: "thread",
    tool_call_id: "cm1/1",
    parent_tool_call_id: "cm1",
    tool: "write",
    input: {},
    ...over,
  }) as PolicyCheckFrame;
const event = (type: string, toolCallId: string, runId = "run"): PiEventFrame =>
  ({ v: 1, type: "pi.event", run_id: runId, event: { type, toolCallId } }) as never;

describe("NestedChecks (KOBE-1076)", () => {
  it("aborts exactly the checks waiting under the call that ended", () => {
    const nested = new NestedChecks();
    const add = (over: Partial<PolicyCheckFrame>) => {
      const abort = new AbortController();
      nested.started(check(over), abort);
      return abort.signal;
    };
    const waiting = add({});
    const { parent_tool_call_id: _parent, ...plain } = check({ request_id: "pc_2" });
    const topLevel = new AbortController();
    nested.started(plain as PolicyCheckFrame, topLevel);
    const otherScript = add({ request_id: "pc_3", parent_tool_call_id: "cm2" });
    const otherRun = add({ request_id: "pc_4", run_id: "run2" });
    const answered = add({ request_id: "pc_5" });
    nested.answered(check({ request_id: "pc_5" }));

    nested.observe(event("tool_execution_start", "cm1"));
    nested.observe(event("tool_execution_update", "cm1"));
    nested.observe(event("tool_execution_end", "cm1/9"));
    expect(waiting.aborted).toBe(false);
    nested.observe(event("tool_execution_end", "cm1"));
    expect(waiting.aborted).toBe(true);
    for (const s of [topLevel.signal, otherScript, otherRun, answered])
      expect(s.aborted).toBe(false);
  });

  it("knows a script that already ended, in its own run only", () => {
    const nested = new NestedChecks();
    expect(nested.parentEnded(check({}))).toBe(false);
    nested.observe(event("tool_execution_end", "cm1"));
    expect(nested.parentEnded(check({}))).toBe(true);
    expect(nested.parentEnded(check({ run_id: "run2" }))).toBe(false);
    const { parent_tool_call_id: _parent, ...plain } = check({});
    expect(nested.parentEnded(plain as PolicyCheckFrame)).toBe(false);
  });

  it("reports a script's ask_user calls once, on its end", () => {
    const nested = new NestedChecks();
    nested.started(check({ tool: "ask_user" }), new AbortController());
    nested.answered(check({ tool: "ask_user" }));
    expect(nested.observe(event("tool_execution_end", "cm2"))).toEqual([]);
    const ask = { runId: "run", threadId: "thread", toolCallId: "cm1/1" };
    expect(nested.askEnded("run", "cm1/1")).toBe(false);
    expect(nested.observe(event("tool_execution_end", "cm1"))).toEqual([ask]);
    expect(nested.askEnded("run", "cm1/1")).toBe(true);
    expect(nested.askEnded("run", "cm2/1") || nested.askEnded("run2", "cm1/1")).toBe(false);
    expect(nested.observe(event("tool_execution_end", "cm1"))).toEqual([]);
  });

  it("remembers a bounded number of ended calls", () => {
    const nested = new NestedChecks();
    for (let i = 0; i <= ENDED_CALLS_MAX; i += 1)
      nested.observe(event("tool_execution_end", `c${i}`));
    expect(nested.parentEnded(check({ parent_tool_call_id: "c0" }))).toBe(false);
    expect(nested.parentEnded(check({ parent_tool_call_id: `c${ENDED_CALLS_MAX}` }))).toBe(true);
  });

  it("aborts a shared file call whose approval outlives its check (KOBE-1211)", () => {
    const nested = new NestedChecks();
    const start = (over: Partial<PolicyCheckFrame>) => {
      const frame = check({ tool: "save_shared_files", ...over });
      nested.started(frame, new AbortController());
      nested.answered(frame);
    };
    start({});
    start({ request_id: "pc_2", tool_call_id: "cm2/1", parent_tool_call_id: "cm2" });
    const mine = nested.scriptSignal("run", "cm1/1");
    nested.observe(event("tool_execution_end", "cm1"));
    expect(mine?.aborted).toBe(true);
    // Also for a frame that comes after the script's end.
    expect(nested.scriptSignal("run", "cm1/1")?.aborted).toBe(true);
    expect(nested.scriptSignal("run", "cm2/1")?.aborted).toBe(false);
    // A call outside a script has none.
    expect(nested.scriptSignal("run", "plain")).toBeUndefined();
  });

  it("aborts the oldest call when it has to forget it", () => {
    const nested = new NestedChecks();
    const frame = check({ tool: "delete_shared_files" });
    nested.started(frame, new AbortController());
    const first = nested.scriptSignal("run", "cm1/1");
    for (let i = 0; i < 300; i++) {
      nested.started({ ...frame, tool_call_id: `cm1/x${i}` }, new AbortController());
    }
    expect(first?.aborted).toBe(true);
  });
});
