import type { KaijuEvent, KaijuEventPayload, KaijuEventType } from "@kaiju/protocol";
import { describe, expect, it } from "vitest";
import { applyRunEvents, newLiveRun } from "./live";
import { nestedCallRows, nestedCallStandsOut, parseNestedCalls } from "./nested-calls";
import { loadResumePoint, saveResumePoint } from "./resume";

/** KOBE-1076: a script's calls, from the stream and from Pi's record on its result. */
const RUN = "00000000-0000-4000-8000-000000000101";

function run(...events: { [T in KaijuEventType]: [T, KaijuEventPayload<T>] }[KaijuEventType][]) {
  return applyRunEvents(
    newLiveRun(RUN),
    events.map(
      ([type, payload], i) =>
        ({ run_id: RUN, seq: i + 1, ts: "2026-12-30T10:00:00Z", type, payload }) as KaijuEvent,
    ),
  ).run;
}
const call = (id: string, tool: string, input: object, parent?: string) =>
  [
    "tool.call",
    {
      tool_call_id: id,
      tool,
      input: input as Record<string, unknown>,
      risk: "read",
      ...(parent === undefined ? {} : { parent_tool_call_id: parent }),
    },
  ] as ["tool.call", KaijuEventPayload<"tool.call">];
const result = (id: string, tool: string, preview: string, error = false) =>
  ["tool.result", { tool_call_id: id, tool, is_error: error, preview, truncated: false }] as [
    "tool.result",
    KaijuEventPayload<"tool.result">,
  ];

const script = [
  call("cm1", "codemode", { code: "…" }),
  call("cm1/1", "read", { path: "a.txt" }, "cm1"),
  call("cm1/2", "bash", { command: "ls" }, "cm1"),
  result("cm1/1", "read", "text of a"),
] as const;

describe("live", () => {
  it("a script's calls are activity under it, never steps of the answer", () => {
    const live = run(...script);
    expect(live.messages.flatMap((m) => m.parts)).toEqual([{ kind: "tool", toolCallId: "cm1" }]);
    expect(nestedCallRows("cm1", live.tools, [], false)).toMatchObject([
      { toolCallId: "cm1/1", toolName: "read", result: "text of a", unfinished: false },
      { toolCallId: "cm1/2", toolName: "bash", args: { command: "ls" }, unfinished: false },
    ]);
    expect(nestedCallRows("cm1/1", live.tools, [], false)).toEqual([]);
  });

  it("a call its script left behind did not finish", () => {
    const live = run(...script, result("cm1", "codemode", "Script failed", true));
    expect(nestedCallRows("cm1", live.tools, [], true).map((r) => r.unfinished)).toEqual([
      false,
      true,
    ]);
  });

  it("a resume point keeps a script's small inputs, which no entry holds yet", () => {
    const store = new Map<string, string>();
    const kv = {
      get: (k: string) => store.get(k) ?? null,
      set: (k: string, v: string) => void store.set(k, v),
      remove: (k: string) => void store.delete(k),
    };
    const live = {
      ...run(...script, call("cm1/3", "write", { content: "x".repeat(5_000) }, "cm1")),
      committed: ["e1"],
      messages: [],
    };
    saveResumePoint(kv, live);
    const back = loadResumePoint(kv, RUN, new Set(["e1"]));
    expect(back?.tools["cm1/2"]?.call?.input).toEqual({ command: "ls" });
    expect(back?.tools["cm1/3"]?.call?.input).toEqual({});
    expect(back?.tools.cm1?.call?.input).toEqual({});
  });
});

describe("stored", () => {
  const stored = parseNestedCalls({
    calls: [
      { id: "cm1/1", name: "read", status: "ok", arguments: { path: "a.txt" }, durationMs: 12 },
      { id: "cm1/2", name: "write", status: "error", error: "policy.denied: no", arguments: {} },
      { id: "cm1/3", name: "bash", status: "unfinished", argumentsBytes: 9_000 },
    ],
    complete: false,
  });

  it("gives the same rows after a reload: how each ended, without outputs", () => {
    expect(nestedCallRows("cm1", undefined, stored, true)).toMatchObject([
      { toolCallId: "cm1/1", args: { path: "a.txt" }, result: "", isError: false, durationMs: 12 },
      { toolCallId: "cm1/2", result: "policy.denied: no", isError: true, unfinished: false },
      { toolCallId: "cm1/3", argsNote: "Input not kept (9 KB)", unfinished: true },
    ]);
  });

  it("completes the live rows without repeating them", () => {
    const rows = nestedCallRows("cm1", run(...script).tools, stored, true);
    expect(rows.map((r) => r.toolCallId)).toEqual(["cm1/1", "cm1/2", "cm1/3"]);
    expect(rows[0]?.result).toBe("text of a");
    expect(rows[0]?.durationMs).toBe(12);
  });

  it("reads anything else as no calls", () => {
    for (const bad of [undefined, null, "x", [], { calls: "x" }, { calls: [null, { id: 1 }] }])
      expect(parseNestedCalls(bad)).toEqual([]);
  });
});

describe("nestedCallStandsOut", () => {
  it("is true for a call that asked, was denied or left something, not for a plain one", () => {
    const live = run(...script, [
      "policy.denied",
      {
        tool_call_id: "cm1/2",
        tool: "bash",
        reasons: [{ code: "agent_tool_deny", stage: "team_deny", message: "no" }],
      },
    ]);
    expect(nestedCallStandsOut(live.tools["cm1/1"])).toBe(false);
    expect(nestedCallStandsOut(live.tools["cm1/2"])).toBe(true);
    expect(nestedCallStandsOut(undefined)).toBe(false);
  });
});
