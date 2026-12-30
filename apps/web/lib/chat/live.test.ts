import type { KaijuEvent, KaijuEventPayload, KaijuEventType } from "@kaiju/protocol";
import { describe, expect, it } from "vitest";
import { MAX_ELICITATIONS, MAX_ITEMS, applyRunEvents, newLiveRun, type LiveRun } from "./live";

const RUN = "00000000-0000-4000-8000-000000000101";
const THREAD = "00000000-0000-4000-8000-000000000201";

let seq = 0;
function ev<T extends KaijuEventType>(
  type: T,
  payload: KaijuEventPayload<T>,
  at?: number,
): KaijuEvent {
  seq = at ?? seq + 1;
  return { run_id: RUN, seq, ts: "2026-10-02T10:00:00Z", type, payload } as KaijuEvent;
}

function apply(run: LiveRun, events: KaijuEvent[]) {
  return applyRunEvents(run, events);
}

describe("context.omitted (KOBE-77)", () => {
  it("is a run notice, and replaying the stream from 0 rebuilds it once", () => {
    seq = 0;
    const events = [
      ev("run.started", { thread_id: THREAD, agent_id: null, agent_version: null }),
      ev("context.omitted", {
        items: [{ kind: "skill", name: "sql-helper", reason: "blocklisted" }],
      }),
    ];
    const first = applyRunEvents(newLiveRun(RUN), events).run;
    expect(first.notices.map((n) => n.type)).toEqual(["context.omitted"]);
    const replayed = applyRunEvents(first, events).run;
    expect(replayed.notices).toHaveLength(1);
    expect(applyRunEvents(newLiveRun(RUN), events).run.notices).toEqual(first.notices);
  });

  it("KOBE-1044: a run whose items were all shown before adds no notice; one new item does", () => {
    seq = 0;
    const repeated = {
      kind: "skill",
      name: "sql-helper",
      reason: "blocklisted",
      repeated: true,
    } as const;
    const started = () =>
      ev("run.started", { thread_id: THREAD, agent_id: null, agent_version: null });
    const none = applyRunEvents(newLiveRun(RUN), [
      started(),
      ev("context.omitted", { items: [repeated] }),
    ]).run;
    expect(none.notices).toEqual([]);
    seq = 0;
    const some = applyRunEvents(newLiveRun(RUN), [
      started(),
      ev("context.omitted", {
        items: [repeated, { kind: "connector", name: "github", reason: "not_user_connected" }],
      }),
    ]).run;
    expect(some.notices.map((n) => n.type)).toEqual(["context.omitted"]);
  });
});

describe("tool.progress (KOBE-985)", () => {
  it("keeps the newest progress on its tool call, beside the result", () => {
    seq = 0;
    const tool = "mcp__jira__search";
    const { run } = apply(newLiveRun(RUN), [
      ev("tool.call", { tool_call_id: "tc1", tool, input: {}, risk: "read" }),
      ev("tool.progress", { tool_call_id: "tc1", tool, progress: 1, total: 4 }),
      ev("tool.progress", { tool_call_id: "tc1", tool, progress: 3, total: 4, message: "three" }),
    ]);
    expect(run.tools.tc1?.progress).toEqual({
      tool_call_id: "tc1",
      tool,
      progress: 3,
      total: 4,
      message: "three",
    });
    const ended = apply(run, [
      ev("tool.result", {
        tool_call_id: "tc1",
        tool,
        is_error: false,
        preview: "",
        truncated: false,
      }),
    ]).run;
    expect(ended.tools.tc1?.result).toBeDefined();
  });
});

describe("connector input requests (KOBE-986)", () => {
  const tool = "mcp__jira__create_issue";
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const requested = (n: number) =>
    ev("elicitation.requested", {
      elicitation_id: id(n),
      tool_call_id: "tc1",
      tool,
      connector: "jira",
      mode: "form",
      message: `Round ${n}`,
      fields: [],
      expires_at: "2026-10-02T10:10:00Z",
    });

  it("keeps a request on its tool call, then its answer beside it", () => {
    seq = 0;
    const { run } = apply(newLiveRun(RUN), [
      ev("tool.call", { tool_call_id: "tc1", tool, input: {}, risk: "write" }),
      requested(1),
    ]);
    expect(run.tools.tc1?.elicitations?.map((e) => e.requested?.message)).toEqual(["Round 1"]);
    expect(run.tools.tc1?.elicitations?.[0]?.resolved).toBeUndefined();
    const answered = apply(run, [
      ev("elicitation.resolved", {
        elicitation_id: id(1),
        tool_call_id: "tc1",
        tool,
        connector: "jira",
        action: "accept",
        by: "member",
      }),
      requested(2),
    ]).run;
    const list = answered.tools.tc1?.elicitations ?? [];
    expect(list.map((e) => e.elicitationId)).toEqual([id(1), id(2)]);
    expect(list[0]?.resolved?.action).toBe("accept");
    expect(list[0]?.requested?.message).toBe("Round 1");
    expect(run.tools.tc1?.elicitations?.[0]?.resolved).toBeUndefined();
  });

  it("keeps a refusal no card was shown for", () => {
    seq = 0;
    const { run } = apply(newLiveRun(RUN), [
      ev("elicitation.resolved", {
        elicitation_id: id(9),
        tool_call_id: "tc1",
        tool,
        connector: "jira",
        action: "decline",
        by: "kaiju",
        reason: "secret_fields",
      }),
    ]);
    const only = run.tools.tc1?.elicitations?.[0];
    expect(only?.requested).toBeUndefined();
    expect(only?.resolved?.reason).toBe("secret_fields");
  });

  it("keeps only the newest rounds of one call", () => {
    seq = 0;
    const events = Array.from({ length: MAX_ELICITATIONS + 3 }, (_, i) => requested(i + 1));
    const { run } = apply(newLiveRun(RUN), events);
    const list = run.tools.tc1?.elicitations ?? [];
    expect(list).toHaveLength(MAX_ELICITATIONS);
    expect(list.at(-1)?.elicitationId).toBe(id(MAX_ELICITATIONS + 3));
    expect(list[0]?.elicitationId).toBe(id(4));
  });
});

describe("tool.task (KOBE-987)", () => {
  it("marks the call as parked with Kaiju's task id", () => {
    seq = 0;
    const tool = "mcp__ci__build";
    const task = "7d7c5b0e-1f43-4a39-9b52-2f1f3c0a9e11";
    const { run } = apply(newLiveRun(RUN), [
      ev("tool.call", { tool_call_id: "tc1", tool, input: {}, risk: "read" }),
      ev("tool.task", { tool_call_id: "tc1", tool, task, state: "working" }),
    ]);
    expect(run.tools.tc1?.task).toEqual({ tool_call_id: "tc1", tool, task, state: "working" });
  });
});

describe("applyRunEvents", () => {
  it("assembles deltas per message and content index, then drops them when the entry commits", () => {
    seq = 0;
    const events = [
      ev("run.started", { thread_id: THREAD, agent_id: null, agent_version: null }),
      ev("reasoning.delta", { message_id: "m1", content_index: 0, delta: "think" }),
      ev("text.delta", { message_id: "m1", content_index: 1, delta: "Hel" }),
      ev("text.delta", { message_id: "m1", content_index: 1, delta: "lo" }),
    ];
    const { run } = apply(newLiveRun(RUN), events);
    expect(run.started).toBe(true);
    expect(run.messages).toEqual([
      {
        messageId: "m1",
        parts: [
          { kind: "reasoning", contentIndex: 0, text: "think" },
          { kind: "text", contentIndex: 1, text: "Hello" },
        ],
      },
    ]);
    const committed = apply(run, [
      ev("entry.committed", {
        entry_id: "e1",
        parent_id: null,
        entry_type: "message",
        payload: { type: "message", message: { role: "user", content: "q" } },
      }),
      ev("entry.committed", {
        entry_id: "e2",
        parent_id: "e1",
        entry_type: "message",
        message_id: "m1",
        payload: { type: "message", message: { role: "assistant", content: [] } },
      }),
      ev("text.delta", { message_id: "m1", content_index: 1, delta: "late" }),
    ]);
    expect(committed.run.messages).toEqual([]);
    expect(committed.run.promptCommitted).toBe(true);
    expect(committed.run.committed).toEqual(["e1", "e2"]);
    expect(committed.entries.map((e) => e.entryId)).toEqual(["e1", "e2"]);
  });

  it("drops events at or below the last seq, so a replay from 0 changes nothing", () => {
    seq = 0;
    const events = [
      ev("run.started", { thread_id: THREAD, agent_id: null, agent_version: null }),
      ev("text.delta", { message_id: "m1", content_index: 0, delta: "a" }),
      ev("text.delta", { message_id: "m1", content_index: 0, delta: "b" }),
    ];
    const once = apply(newLiveRun(RUN), events).run;
    const twice = apply(once, events).run;
    expect(twice).toBe(once);
    const overlap = apply(apply(newLiveRun(RUN), events.slice(0, 2)).run, events).run;
    expect(overlap).toEqual(once);
  });

  it("tracks tool calls, results, policy denials, egress blocks and approvals by tool call", () => {
    seq = 0;
    const { run } = apply(newLiveRun(RUN), [
      ev("tool.call", {
        tool_call_id: "tc1",
        message_id: "m1",
        tool: "bash",
        input: { cmd: "pip install x" },
        risk: "destructive",
      }),
      ev("egress.blocked", { domain: "pypi.org", tool_call_id: "tc1", request_access: true }),
      ev("tool.result", {
        tool_call_id: "tc1",
        tool: "bash",
        is_error: true,
        preview: "blocked",
        truncated: false,
      }),
      ev("policy.denied", {
        tool_call_id: "tc2",
        tool: "mcp__jira__delete",
        reasons: [
          {
            code: "team_deny_rule",
            stage: "team_deny",
            message: "Deleting Jira issues is not allowed",
          },
        ],
      }),
      ev("egress.blocked", { domain: "example.com", request_access: false }),
    ]);
    expect(run.tools.tc1?.call?.tool).toBe("bash");
    expect(run.tools.tc1?.result?.is_error).toBe(true);
    expect(run.tools.tc1?.egressBlocked.map((b) => b.domain)).toEqual(["pypi.org"]);
    expect(run.tools.tc2?.denied?.reasons[0]?.message).toBe("Deleting Jira issues is not allowed");
    expect(run.notices.map((n) => n.type)).toEqual(["egress.blocked"]);
    expect(run.messages).toEqual([
      { messageId: "m1", parts: [{ kind: "tool", toolCallId: "tc1" }] },
    ]);
  });

  it("removes live tool parts once an entry with that tool call commits", () => {
    seq = 0;
    const { run } = apply(newLiveRun(RUN), [
      ev("tool.call", { tool_call_id: "tc1", tool: "read", input: {}, risk: "read" }),
      ev("entry.committed", {
        entry_id: "e2",
        parent_id: "e1",
        entry_type: "message",
        payload: {
          message: {
            role: "assistant",
            content: [{ type: "toolCall", id: "tc1", name: "read", arguments: {} }],
          },
        },
      }),
    ]);
    expect(run.messages).toEqual([]);
  });

  it("clears the waking notice at the first sign of work and keeps the terminal event last", () => {
    seq = 0;
    const waking = apply(newLiveRun(RUN), [ev("sandbox.waking", { reason: "hibernated" })]).run;
    expect(waking.waking).toBe("hibernated");
    const working = apply(waking, [
      ev("text.delta", { message_id: "m1", content_index: 0, delta: "x" }),
    ]).run;
    expect(working.waking).toBeUndefined();
    const ended = apply(working, [
      ev("run.completed", { leaf_entry_id: "e9" }),
      ev("text.delta", { message_id: "m2", content_index: 0, delta: "after the end" }),
    ]).run;
    expect(ended.terminal?.type).toBe("run.completed");
    expect(ended.messages).toEqual([]); // completed: the entries are the record
    expect(ended.lastSeq).toBe(3); // nothing after the terminal event
  });

  it("ignores events of another run", () => {
    const other = {
      ...ev("text.delta", { message_id: "m1", content_index: 0, delta: "x" }),
      run_id: THREAD,
    };
    expect(apply(newLiveRun(RUN), [other]).run.lastSeq).toBe(0);
  });

  it("dedupes blocked domains, artifacts and files, and keeps at most 50 of each", () => {
    seq = 0;
    const events: KaijuEvent[] = [];
    for (let i = 0; i < 3; i++) {
      events.push(
        ev("egress.blocked", { domain: "pypi.org", tool_call_id: "tc1", request_access: true }),
      );
      events.push(ev("egress.blocked", { domain: "pypi.org", request_access: true }));
    }
    for (let i = 0; i < 80; i++) {
      events.push(ev("egress.blocked", { domain: `d${i}.example`, request_access: false }));
      events.push(
        ev("file.shared", {
          file_id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
          tool_call_id: "tc1",
          name: "f",
          size: 1,
        }),
      );
    }
    const { run } = apply(newLiveRun(RUN), events);
    expect(run.tools.tc1?.egressBlocked).toHaveLength(1);
    expect(run.notices).toHaveLength(MAX_ITEMS);
    expect(run.notices.at(-1)).toMatchObject({ payload: { domain: "d79.example" } });
    const domains = run.notices.map((n) => (n.type === "egress.blocked" ? n.payload.domain : ""));
    expect(new Set(domains).size).toBe(domains.length);
    expect(run.tools.tc1?.files).toHaveLength(MAX_ITEMS);
  });
});

describe("context tokens (KOBE-211)", () => {
  const committed = (id: string, message: Record<string, unknown>) =>
    ev("entry.committed", {
      entry_id: id,
      parent_id: null,
      entry_type: "message",
      payload: { type: "message", id, parentId: null, message } as never,
    });

  it("follow each assistant message's usage as it commits; the prompt and offloaded entries leave them", () => {
    seq = 0;
    const start = ev("run.started", { thread_id: THREAD, agent_id: null, agent_version: null });
    const first = apply(newLiveRun(RUN), [
      start,
      committed("u1", { role: "user", content: "hi" }),
    ]).run;
    expect(first.contextTokens).toBeUndefined();
    const second = apply(first, [
      committed("a1", { role: "assistant", content: [], usage: { input: 900, cacheRead: 99_100 } }),
    ]).run;
    expect(second.contextTokens).toBe(100_000);
    const third = apply(second, [
      ev("entry.committed", { entry_id: "a2", parent_id: "a1", entry_type: "message" }),
      committed("t1", { role: "toolResult", content: [] }),
    ]).run;
    expect(third.contextTokens).toBe(100_000);
    const fourth = apply(third, [
      committed("a3", {
        role: "assistant",
        content: [],
        usage: { input: 5_000, cacheRead: 100_000 },
      }),
    ]).run;
    expect(fourth.contextTokens).toBe(105_000);
  });

  it("count cache writes, and become unknown after a compaction until the next message", () => {
    seq = 0;
    const start = ev("run.started", { thread_id: THREAD, agent_id: null, agent_version: null });
    const written = apply(newLiveRun(RUN), [
      start,
      // Anthropic via Pi: the prompt written to the cache is neither input nor cache read.
      committed("a1", {
        role: "assistant",
        content: [],
        usage: { input: 3, cacheRead: 0, cacheWrite: 180_000 },
      }),
    ]).run;
    expect(written.contextTokens).toBe(180_003);
    const compacted = apply(written, [
      ev("entry.committed", {
        entry_id: "c1",
        parent_id: "a1",
        entry_type: "compaction",
        payload: { type: "compaction", id: "c1", summary: "…", tokensBefore: 180_003 } as never,
      }),
    ]).run;
    expect(compacted.contextTokens).toBeNull();
    const next = apply(compacted, [
      committed("a2", {
        role: "assistant",
        content: [],
        usage: { input: 20_000, cacheRead: 0, cacheWrite: 0 },
      }),
    ]).run;
    expect(next.contextTokens).toBe(20_000);
  });
});

describe("file.edit_proposed (KOBE-463)", () => {
  it("lands on its tool call, so the card can offer Review while the run streams", () => {
    seq = 0;
    const proposal = {
      tool_call_id: "call-9",
      path: "notes.md",
      base_sha256: "a".repeat(64),
      content: "new\n",
      summary: "Tidies the note",
    };
    const events = [
      ev("run.started", { thread_id: THREAD, agent_id: null, agent_version: null }),
      ev("tool.call", {
        tool_call_id: "call-9",
        tool: "propose_file_edit",
        input: {},
        risk: "read",
      }),
      ev("file.edit_proposed", proposal),
    ];
    const run = applyRunEvents(newLiveRun(RUN), events).run;
    expect(run.tools["call-9"]?.fileEdit).toEqual(proposal);
    expect(run.notices).toEqual([]);
  });
});

describe("file.opened (KOBE-484)", () => {
  it("lands on its tool call (the card's Open again), not as a notice", () => {
    seq = 0;
    const opened = { tool_call_id: "call-4", path: "notes.md" };
    const events = [
      ev("run.started", { thread_id: THREAD, agent_id: null, agent_version: null }),
      ev("tool.call", { tool_call_id: "call-4", tool: "open_file", input: {}, risk: "read" }),
      ev("file.opened", opened),
    ];
    const run = applyRunEvents(newLiveRun(RUN), events).run;
    expect(run.tools["call-4"]?.fileOpened).toEqual(opened);
    expect(run.notices).toEqual([]);
  });
});

describe("notebook events (KOBE-464)", () => {
  it("are ignored by the chat stream until the notebook view (KOBE-465)", () => {
    seq = 0;
    const exec_id = "9b2f6a1e-3c4d-4e5f-8a6b-7c8d9e0f1a2b";
    const before = applyRunEvents(newLiveRun(RUN), [
      ev("run.started", { thread_id: THREAD, agent_id: null, agent_version: null }),
    ]).run;
    const after = applyRunEvents(before, [
      ev("notebook.started", { exec_id, origin: "user", path: "a.ipynb", cell_id: "c1" }),
      ev("notebook.output", {
        exec_id,
        index: 0,
        output: { output_type: "stream", name: "stdout", text: "2\n" },
      }),
      ev("notebook.finished", {
        exec_id,
        status: "ok",
        execution_count: 1,
        outputs: 1,
        truncated: false,
        saved: null,
      }),
    ]).run;
    expect(after.notices).toEqual(before.notices);
    expect(after.tools).toEqual(before.tools);
  });
});

describe("tool clocks (KOBE-871)", () => {
  const at = (iso: string, e: KaijuEvent): KaijuEvent => ({ ...e, ts: iso });
  const call = () =>
    ev("tool.call", {
      tool_call_id: "tc1",
      message_id: "m1",
      tool: "bash",
      input: {},
      risk: "read",
    });
  const approval = {
    approval_id: "00000000-0000-4000-8000-000900000001",
    tool_call_id: "tc1",
    tool: "bash",
    input: {},
    risk: "write" as const,
    reasons: [],
    expires_at: "2026-12-03T11:00:00Z",
  };

  it("keeps the call, approval wait and result times of each tool call", () => {
    seq = 0;
    const { run } = apply(newLiveRun(RUN), [
      at("2026-12-03T10:00:00.000Z", call()),
      at("2026-12-03T10:00:01.000Z", ev("approval.requested", approval)),
      at(
        "2026-12-03T10:00:31.000Z",
        ev("approval.resolved", {
          approval_id: approval.approval_id,
          tool_call_id: "tc1",
          decision: "allowed",
          cause: "user",
          remembered: false,
        }),
      ),
      at(
        "2026-12-03T10:00:34.000Z",
        ev("tool.result", {
          tool_call_id: "tc1",
          tool: "bash",
          is_error: false,
          preview: "ok",
          truncated: false,
        }),
      ),
    ]);
    const clock = run.tools.tc1?.clock;
    expect(clock?.callAt).toBe(Date.parse("2026-12-03T10:00:00.000Z"));
    expect(clock?.waitedMs).toBe(30_000);
    expect(clock?.resultAt).toBe(Date.parse("2026-12-03T10:00:34.000Z"));
  });

  it("learns this browser's clock offset from live events only (ac-5)", () => {
    seq = 0;
    const ts = "2026-12-03T10:00:00.000Z";
    const received = Date.parse(ts) + 40_000;
    const replayed = applyRunEvents(newLiveRun(RUN), [at(ts, call())], {
      receivedAt: received,
      historySeq: 5,
    }).run;
    expect(replayed.clock).toEqual({ replay: 40_000 });
    const live = applyRunEvents(
      replayed,
      [
        at(
          "2026-12-03T10:00:39.900Z",
          ev(
            "text.delta",
            {
              message_id: "m2",
              content_index: 0,
              delta: "x",
            },
            6,
          ),
        ),
      ],
      { receivedAt: received, historySeq: 5 },
    ).run;
    expect(live.clock).toEqual({ replay: 40_000, live: 100 });
  });

  it("observes nothing without a receipt time", () => {
    seq = 0;
    expect(apply(newLiveRun(RUN), [call()]).run.clock).toBeUndefined();
  });
});

describe("control events before their tool.call (KOBE-954)", () => {
  // KOBE-953: under a Pi event backlog the server can append a call's approval, denial or file
  // proposal before the `tool.call` that the queued Pi events still carry.
  const at = (iso: string, e: KaijuEvent): KaijuEvent => ({ ...e, ts: iso });
  const call = (id: string, tool: string) =>
    ev("tool.call", { tool_call_id: id, message_id: "m1", tool, input: {}, risk: "write" });
  const approval = {
    approval_id: "00000000-0000-4000-8000-000900000002",
    tool_call_id: "tc1",
    tool: "bash",
    input: {},
    risk: "write" as const,
    reasons: [],
    expires_at: "2026-12-03T11:00:00Z",
  };
  const resolved = {
    approval_id: approval.approval_id,
    tool_call_id: "tc1",
    decision: "allowed" as const,
    cause: "user" as const,
    remembered: false,
  };
  const denied = {
    tool_call_id: "tc2",
    tool: "mcp__jira__delete",
    reasons: [{ code: "team_deny_rule" as const, stage: "team_deny" as const, message: "No" }],
  };
  const proposal = {
    tool_call_id: "tc3",
    path: "notes.md",
    base_sha256: "a".repeat(64),
    content: "new\n",
    summary: "Tidies the note",
  };
  const result = (id: string) =>
    ev("tool.result", {
      tool_call_id: id,
      tool: "bash",
      is_error: false,
      preview: "ok",
      truncated: false,
    });

  it("keeps each call's approval, denial and proposal, and one tool part per call", () => {
    seq = 0;
    const { run } = apply(newLiveRun(RUN), [
      ev("approval.requested", approval),
      ev("policy.denied", denied),
      ev("file.edit_proposed", proposal),
      call("tc1", "bash"),
      call("tc2", "mcp__jira__delete"),
      call("tc3", "propose_file_edit"),
      ev("approval.resolved", resolved),
      result("tc1"),
    ]);
    expect(run.tools.tc1?.approvalRequested).toEqual(approval);
    expect(run.tools.tc1?.approvalResolved).toEqual(resolved);
    expect(run.tools.tc1?.call?.tool).toBe("bash");
    expect(run.tools.tc1?.result?.is_error).toBe(false);
    expect(run.tools.tc2?.denied).toEqual(denied);
    expect(run.tools.tc2?.call?.tool).toBe("mcp__jira__delete");
    expect(run.tools.tc3?.fileEdit).toEqual(proposal);
    expect(run.tools.tc3?.call?.tool).toBe("propose_file_edit");
    expect(run.messages).toEqual([
      {
        messageId: "m1",
        parts: [
          { kind: "tool", toolCallId: "tc1" },
          { kind: "tool", toolCallId: "tc2" },
          { kind: "tool", toolCallId: "tc3" },
        ],
      },
    ]);
  });

  it("leaves the approval wait out of the tool's time when the call arrives after the allow", () => {
    seq = 0;
    const { run } = apply(newLiveRun(RUN), [
      at("2026-12-03T10:00:01.000Z", ev("approval.requested", approval)),
      at("2026-12-03T10:00:31.000Z", ev("approval.resolved", resolved)),
      at("2026-12-03T10:00:40.000Z", call("tc1", "bash")),
      at("2026-12-03T10:00:44.000Z", result("tc1")),
    ]);
    const clock = run.tools.tc1?.clock;
    expect(clock?.callAt).toBe(Date.parse("2026-12-03T10:00:01.000Z"));
    expect(clock?.waitedMs).toBe(30_000);
    expect(clock?.resultAt).toBe(Date.parse("2026-12-03T10:00:44.000Z"));
  });
});

describe("skill.draft_saved (KOBE-963)", () => {
  const D1 = "00000000-0000-4000-8000-000000000301";
  const D2 = "00000000-0000-4000-8000-000000000302";
  it("keeps the drafts the run created, once each, for the builder to open", () => {
    seq = 0;
    const saved = (id: string, created: boolean, tc: string) =>
      ev("skill.draft_saved", { tool_call_id: tc, draft_id: id, name: "weekly-report", created });
    const run = apply(newLiveRun(RUN), [
      saved(D1, true, "tc1"),
      saved(D1, false, "tc2"),
      saved(D2, false, "tc3"),
      saved(D1, true, "tc4"),
    ]).run;
    expect(run.skillDraftsCreated).toEqual([D1]);
  });
});

describe("agent.draft_saved (KOBE-1035)", () => {
  const A1 = "00000000-0000-4000-8000-000000000401";
  const A2 = "00000000-0000-4000-8000-000000000402";
  it("keeps the agent drafts the run created, once each, for the builder tab to open", () => {
    seq = 0;
    const saved = (id: string, status: "created" | "updated", tc: string) =>
      ev("agent.draft_saved", { tool_call_id: tc, agent_id: id, name: "Reporter", status });
    const proposal = ev("agent.draft_saved", {
      tool_call_id: "tc9",
      name: "Reporter",
      status: "proposal",
      proposal: { frontmatter: { name: "Reporter" }, prompt: "Report.", memory: null },
    });
    const run = apply(newLiveRun(RUN), [
      saved(A1, "created", "tc1"),
      saved(A1, "updated", "tc2"),
      saved(A2, "updated", "tc3"),
      proposal,
      saved(A1, "created", "tc4"),
    ]).run;
    expect(run.agentDraftsCreated).toEqual([A1]);
  });
});

describe("agent questions (KOBE-1171)", () => {
  const qid = "00000000-0000-4000-8000-000000001171";
  const asked = () =>
    ev("ask.requested", {
      question_id: qid,
      tool_call_id: "tc9",
      questions: [
        {
          id: "region",
          prompt: "Which region?",
          kind: "single",
          required: true,
          options: [
            { value: "eu", label: "EU" },
            { value: "us", label: "US" },
          ],
        },
      ],
      expires_at: "2026-10-02T10:30:00Z",
    });

  it("keeps the card on its tool call, then how it ended; a replay rebuilds the same", () => {
    seq = 0;
    const events = [
      ev("tool.call", { tool_call_id: "tc9", tool: "ask_user", input: {}, risk: "read" }),
      asked(),
      ev("ask.resolved", {
        question_id: qid,
        tool_call_id: "tc9",
        status: "answered",
        by: "member",
        decided_by: "00000000-0000-4000-8000-000000000001",
        answers: { region: { choice: "eu" } },
      }),
    ];
    const { run } = apply(newLiveRun(RUN), events);
    expect(run.tools.tc9?.question?.requested?.question_id).toBe(qid);
    expect(run.tools.tc9?.question?.resolved?.status).toBe("answered");
    expect(apply(newLiveRun(RUN), events).run.tools.tc9).toEqual(run.tools.tc9);
  });

  it("keeps a question Kaiju declined without a card", () => {
    seq = 0;
    const { run } = apply(newLiveRun(RUN), [
      ev("ask.resolved", {
        question_id: qid,
        tool_call_id: "tc9",
        status: "declined",
        by: "kaiju",
        reason: "unattended",
      }),
    ]);
    expect(run.tools.tc9?.question).toEqual({
      resolved: expect.objectContaining({ reason: "unattended" }),
    });
  });
});
