import { describe, expect, it } from "vitest";
import {
  EVENT_ENTRY_PAYLOAD_MAX_BYTES,
  EVENT_PAYLOAD_MAX_BYTES,
  EVENT_PAYLOAD_SCHEMAS,
  EVENT_TOOL_INPUT_MAX_BYTES,
  EventPayloadTooLargeError,
  jsonByteLength,
  KAIJU_EVENT_TYPES,
  TERMINAL_EVENT_TYPES,
  THREAD_EGRESS_BLOCKED_MAX,
  TOOL_PROGRESS_MESSAGE_MAX,
  threadEgressBlockedResponseSchema,
  formatSseEvent,
  isKaijuEventType,
  isTerminalEventType,
  kaijuEventSchema,
  parseEventPayload,
  decideStreamOpen,
  resolveResumeCursor,
  type KaijuEvent,
} from "./index.js";
import { EVENT_PAYLOAD_EXAMPLES, EXAMPLE_IDS, createInMemoryEventLog } from "./testing/index.js";

describe("Kaiju Event Stream types", () => {
  it("lists every event type from the spec (§6.2) and the epilogue (KOBE-234)", () => {
    expect(KAIJU_EVENT_TYPES).toEqual([
      "run.queued",
      "run.started",
      "sandbox.waking",
      "context.omitted",
      "thread.skill_updated",
      "text.delta",
      "reasoning.delta",
      "tool.call",
      "tool.progress",
      "tool.task",
      "tool.result",
      "approval.requested",
      "approval.resolved",
      "elicitation.requested",
      "elicitation.resolved",
      "ask.requested",
      "ask.resolved",
      "policy.denied",
      "policy.rule_applied",
      "egress.blocked",
      "steer.applied",
      "memory.updated",
      "artifact.created",
      "artifact.updated",
      "file.shared",
      "skill.draft_saved",
      "agent.draft_saved",
      "file.edit_proposed",
      "file.opened",
      "notebook.started",
      "notebook.output",
      "notebook.finished",
      "entry.committed",
      "run.completed",
      "run.failed",
      "run.interrupted",
      "run.budget_stopped",
      "thread.updated",
      "thread.suggestions",
      "memory.pass.progress",
      "memory.pass.completed",
      "memory.pass.failed",
    ]);
  });

  it("recognises known types and rejects unknown ones", () => {
    expect(isKaijuEventType("text.delta")).toBe(true);
    expect(isKaijuEventType("text.deltas")).toBe(false);
    expect(isKaijuEventType(42)).toBe(false);
  });

  it("has exactly one payload schema per type", () => {
    expect(Object.keys(EVENT_PAYLOAD_SCHEMAS).sort()).toEqual([...KAIJU_EVENT_TYPES].sort());
  });

  it("only run.* end states are terminal", () => {
    expect(TERMINAL_EVENT_TYPES).toEqual([
      "run.completed",
      "run.failed",
      "run.interrupted",
      "run.budget_stopped",
    ]);
    expect(isTerminalEventType("run.started")).toBe(false);
  });
});

describe("context.omitted", () => {
  const schema = EVENT_PAYLOAD_SCHEMAS["context.omitted"];
  const item = { kind: "connector", name: "github", reason: "not_user_connected" };

  it("accepts one or more omitted items and every reason", () => {
    expect(schema.safeParse({ items: [item] }).success).toBe(true);
    for (const reason of [
      "agent_exclusive",
      "team_disabled",
      "blocklisted",
      "shadowed_by_agent",
      "not_team_enabled",
      "not_user_connected",
      "no_team_default",
      "not_approved",
      // KOBE-315
      "not_installed",
      "revoked",
      "shadowed",
      "unavailable",
    ]) {
      expect(schema.safeParse({ items: [{ ...item, reason }] }).success).toBe(true);
    }
  });

  it("rejects an empty list, unknown kinds and reasons, and extra keys", () => {
    expect(schema.safeParse({ items: [] }).success).toBe(false);
    expect(schema.safeParse({ items: [{ ...item, kind: "tool" }] }).success).toBe(false);
    expect(schema.safeParse({ items: [{ ...item, reason: "other" }] }).success).toBe(false);
    expect(schema.safeParse({ items: [{ ...item, extra: 1 }] }).success).toBe(false);
  });

  it("is not terminal", () => {
    expect(isTerminalEventType("context.omitted")).toBe(false);
  });
});

describe("egress.blocked reason (KOBE-602)", () => {
  const schema = EVENT_PAYLOAD_SCHEMAS["egress.blocked"];

  it("accepts the older payload without a reason and every fixable reason", () => {
    expect(schema.safeParse({ domain: "pypi.org", request_access: false }).success).toBe(true);
    for (const reason of ["not_enabled", "not_in_ceiling", "forbidden_address"]) {
      expect(schema.safeParse({ domain: "pypi.org", request_access: true, reason }).success).toBe(
        true,
      );
    }
  });

  it("rejects unknown reasons", () => {
    expect(
      schema.safeParse({ domain: "pypi.org", request_access: true, reason: "sni_mismatch" })
        .success,
    ).toBe(false);
  });
});

describe("thread egress-blocked read (KOBE-605)", () => {
  const row = {
    run_id: "00000000-0000-4000-8000-000000000001",
    user_entry_id: "e1",
    seq: 4,
    ts: "2026-11-10T10:00:00.000Z",
    payload: { domain: "example.com", request_access: true, reason: "not_in_ceiling" },
  };

  it("accepts rows with or without a prompt entry", () => {
    expect(threadEgressBlockedResponseSchema.parse({ blocked: [row] })).toEqual({ blocked: [row] });
    expect(
      threadEgressBlockedResponseSchema.safeParse({ blocked: [{ ...row, user_entry_id: null }] })
        .success,
    ).toBe(true);
  });

  it("rejects a bad payload and more than the cap", () => {
    expect(
      threadEgressBlockedResponseSchema.safeParse({
        blocked: [{ ...row, payload: { domain: "" } }],
      }).success,
    ).toBe(false);
    const many = Array.from({ length: THREAD_EGRESS_BLOCKED_MAX + 1 }, (_, i) => ({
      ...row,
      seq: i + 1,
    }));
    expect(threadEgressBlockedResponseSchema.safeParse({ blocked: many }).success).toBe(false);
  });
});

describe("thread.skill_updated (KOBE-315, CE12)", () => {
  const schema = EVENT_PAYLOAD_SCHEMAS["thread.skill_updated"];
  const change = { name: "xlsx", from: "1.4.2", to: "1.4.3" };

  it("lists the skills whose version changed since the thread's previous run", () => {
    expect(schema.safeParse({ thread_id: EXAMPLE_IDS.thread, skills: [change] }).success).toBe(
      true,
    );
  });

  it("rejects an empty list, non-semver versions and extra keys", () => {
    const ok = { thread_id: EXAMPLE_IDS.thread };
    expect(schema.safeParse({ ...ok, skills: [] }).success).toBe(false);
    expect(schema.safeParse({ ...ok, skills: [{ ...change, to: "latest" }] }).success).toBe(false);
    expect(schema.safeParse({ ...ok, skills: [{ ...change, hash: "x" }] }).success).toBe(false);
    expect(isTerminalEventType("thread.skill_updated")).toBe(false);
  });
});

describe("tool.progress (KOBE-985, MCP-3)", () => {
  const schema = EVENT_PAYLOAD_SCHEMAS["tool.progress"];
  const base = { tool_call_id: "tc_9", tool: "mcp__jira__search", progress: 3 };

  it("carries progress, and total and message when the server gave them", () => {
    expect(schema.safeParse(base).success).toBe(true);
    expect(schema.safeParse({ ...base, total: 10, message: "Indexing" }).success).toBe(true);
    expect(schema.safeParse({ ...base, progress: 0.5, total: 1 }).success).toBe(true);
    expect(isTerminalEventType("tool.progress")).toBe(false);
  });

  it("rejects negative or non-finite numbers, a zero total, long messages and extra keys", () => {
    expect(schema.safeParse({ ...base, progress: -1 }).success).toBe(false);
    expect(schema.safeParse({ ...base, progress: Number.POSITIVE_INFINITY }).success).toBe(false);
    expect(schema.safeParse({ ...base, total: 0 }).success).toBe(false);
    const long = "x".repeat(TOOL_PROGRESS_MESSAGE_MAX + 1);
    expect(schema.safeParse({ ...base, message: long }).success).toBe(false);
    expect(schema.safeParse({ ...base, input: {} }).success).toBe(false);
  });
});

describe("tool.task (KOBE-987, MCP-5)", () => {
  const schema = EVENT_PAYLOAD_SCHEMAS["tool.task"];
  const base = {
    tool_call_id: "tc_9",
    tool: "mcp__ci__build",
    task: "7d7c5b0e-1f43-4a39-9b52-2f1f3c0a9e11",
    state: "working",
  };

  it("names the call, Kaiju's task id and its state", () => {
    expect(schema.safeParse(base).success).toBe(true);
    expect(schema.safeParse({ ...base, state: "input_required" }).success).toBe(true);
    expect(isTerminalEventType("tool.task")).toBe(false);
  });

  it("rejects an unknown state, a non-uuid task and extra keys", () => {
    expect(schema.safeParse({ ...base, state: "done" }).success).toBe(false);
    expect(schema.safeParse({ ...base, task: "task-1" }).success).toBe(false);
    expect(schema.safeParse({ ...base, task_id: "task-1" }).success).toBe(false);
  });
});

describe("tool.result app marker (KOBE-438, MCP Apps MA10)", () => {
  const schema = EVENT_PAYLOAD_SCHEMAS["tool.result"];
  const base = {
    tool_call_id: "tc_9",
    tool: "mcp__cat__open_explorer",
    is_error: false,
    preview: "3 namespaces",
    truncated: false,
  };
  const app = {
    connector_id: EXAMPLE_IDS.thread,
    app_id: "a".repeat(64),
    template_sha256: "b".repeat(64),
    result_ref: EXAMPLE_IDS.run,
  };

  it("carries an optional app marker that names the stored result", () => {
    expect(schema.safeParse(base).success).toBe(true);
    expect(schema.safeParse({ ...base, app }).success).toBe(true);
  });

  it("rejects malformed markers and extra keys", () => {
    expect(schema.safeParse({ ...base, app: { ...app, app_id: "x" } }).success).toBe(false);
    expect(
      schema.safeParse({ ...base, app: { ...app, template_sha256: "B".repeat(64) } }).success,
    ).toBe(false);
    expect(schema.safeParse({ ...base, app: { ...app, result_ref: "r1" } }).success).toBe(false);
    expect(schema.safeParse({ ...base, app: { ...app, html: "<p>" } }).success).toBe(false);
  });
});

describe("event payloads", () => {
  it.each(KAIJU_EVENT_TYPES)("accepts the example payload for %s", (type) => {
    expect(parseEventPayload(type, EVENT_PAYLOAD_EXAMPLES[type])).toEqual(
      EVENT_PAYLOAD_EXAMPLES[type],
    );
  });

  it.each(KAIJU_EVENT_TYPES)("rejects unknown keys on %s", (type) => {
    expect(() =>
      parseEventPayload(type, { ...EVENT_PAYLOAD_EXAMPLES[type], surprise: 1 }),
    ).toThrow();
  });

  it.each([
    ["text.delta", { message_id: "m", content_index: -1, delta: "x" }],
    ["text.delta", { message_id: "", content_index: 0, delta: "x" }],
    ["tool.call", { tool_call_id: "tc", tool: "bash", input: {}, risk: "safe" }],
    ["approval.requested", { ...EVENT_PAYLOAD_EXAMPLES["approval.requested"], reasons: [] }],
    [
      "approval.requested",
      { ...EVENT_PAYLOAD_EXAMPLES["approval.requested"], expires_at: "tomorrow" },
    ],
    ["approval.resolved", { ...EVENT_PAYLOAD_EXAMPLES["approval.resolved"], decision: "allow" }],
    ["artifact.created", { ...EVENT_PAYLOAD_EXAMPLES["artifact.created"], kind: "tsx" }],
    ["artifact.updated", { artifact_id: "a", version: 1 }],
    ["run.interrupted", { reason: "crashed", last_entry_id: null, retryable: true }],
    ["run.queued", { thread_id: "t", trigger: "webhook", queue_pos: 1 }],
  ] as const)("rejects an invalid %s payload", (type, payload) => {
    expect(() => parseEventPayload(type, payload)).toThrow();
  });
});

describe("approval.requested admin card (KOBE-623)", () => {
  const example = EVENT_PAYLOAD_EXAMPLES["approval.requested"];
  it("accepts the server's Admin change scope and summary", () => {
    const admin = { scope: "team", scope_label: "Team Research", summary: "Change Ana's role" };
    expect(parseEventPayload("approval.requested", { ...example, admin }).admin).toEqual(admin);
  });
  it.each([
    { scope: "org", scope_label: "x", summary: "y" },
    { scope: "site", scope_label: "", summary: "y" },
    { scope: "site", scope_label: "Whole site", summary: "y".repeat(1001) },
    { scope: "site", scope_label: "Whole site", summary: "y", extra: 1 },
  ])("refuses a malformed admin card %#", (admin) => {
    expect(() => parseEventPayload("approval.requested", { ...example, admin })).toThrow();
  });
});

describe("payload size bounds", () => {
  const big = (bytes: number) => "x".repeat(bytes);

  it("bounds tool.call input at 64 KiB, as the server summarises larger inputs", () => {
    const example = EVENT_PAYLOAD_EXAMPLES["tool.call"];
    expect(() =>
      parseEventPayload("tool.call", {
        ...example,
        input: { content: big(EVENT_TOOL_INPUT_MAX_BYTES) },
      }),
    ).toThrow();
    expect(
      parseEventPayload("tool.call", { ...example, input: { content: big(60 * 1024) } }),
    ).toBeTruthy();
  });

  it("bounds entry.committed payload at 64 KiB (larger entries are stored, not streamed)", () => {
    const example = EVENT_PAYLOAD_EXAMPLES["entry.committed"];
    expect(() =>
      parseEventPayload("entry.committed", {
        ...example,
        payload: { t: big(EVENT_ENTRY_PAYLOAD_MAX_BYTES) },
      }),
    ).toThrow();
  });

  it("bounds every payload at 256 KiB as UTF-8 JSON", () => {
    expect(EVENT_PAYLOAD_MAX_BYTES).toBe(256 * 1024);
    const delta = { ...EVENT_PAYLOAD_EXAMPLES["text.delta"], delta: "é".repeat(130 * 1024) };
    expect(jsonByteLength(delta)).toBeGreaterThan(EVENT_PAYLOAD_MAX_BYTES);
    expect(() => parseEventPayload("text.delta", delta)).toThrow(EventPayloadTooLargeError);
  });
});

describe("event envelope", () => {
  const event: KaijuEvent<"text.delta"> = {
    run_id: EXAMPLE_IDS.run,
    seq: 1042,
    ts: "2026-10-01T22:00:00.123Z",
    type: "text.delta",
    payload: EVENT_PAYLOAD_EXAMPLES["text.delta"],
  };

  it("parses a valid envelope and discriminates on type", () => {
    expect(kaijuEventSchema.parse(event)).toEqual(event);
  });

  it.each([
    ["seq 0", { ...event, seq: 0 }],
    ["fractional seq", { ...event, seq: 1.5 }],
    ["non-UTC ts", { ...event, ts: "2026-10-01T22:00:00+02:00" }],
    ["unknown type", { ...event, type: "text.deltas" }],
    ["payload of another type", { ...event, payload: EVENT_PAYLOAD_EXAMPLES["run.failed"] }],
    ["extra envelope key", { ...event, team_id: "t" }],
  ])("rejects %s", (_label, value) => {
    expect(kaijuEventSchema.safeParse(value).success).toBe(false);
  });

  it("frames SSE with id = seq, event = type, single-line data = envelope", () => {
    const withNewline = { ...event, payload: { ...event.payload, delta: "a\nb\u2028c" } };
    const frame = formatSseEvent(withNewline);
    expect(frame.startsWith("id: 1042\nevent: text.delta\ndata: {")).toBe(true);
    expect(frame.endsWith("}\n\n")).toBe(true);
    expect(frame.split("\n")).toHaveLength(5);
    expect(JSON.parse((frame.split("\n")[2] ?? "").slice("data: ".length))).toEqual(withNewline);
  });
});

describe("resume cursor", () => {
  it.each([
    [{}, 0],
    [{ lastEventId: "41" }, 41],
    [{ startingAfter: "7", lastEventId: "41" }, 41],
    [{ startingAfter: "41", lastEventId: "7" }, 41],
    [{ startingAfter: "", lastEventId: "41" }, 41],
    [{ startingAfter: null, lastEventId: null }, 0],
    [{ startingAfter: "0" }, 0],
  ])("resolves %j to %d", (input, after) => {
    expect(resolveResumeCursor(input)).toEqual({ ok: true, after });
  });

  it.each(["-1", "01", "1.5", "abc", " 3", "99999999999999999"])("rejects %j", (raw) => {
    expect(resolveResumeCursor({ startingAfter: raw })).toEqual({
      ok: false,
      error: "invalid_cursor",
    });
  });
});

describe("stream open decision", () => {
  it.each([
    [{ ended: false, events_compacted: false, last_seq: 5, cursor: 9 }, "stream"],
    [{ ended: true, events_compacted: false, last_seq: 5, cursor: 3 }, "stream"],
    [{ ended: true, events_compacted: false, last_seq: 5, cursor: 5 }, "no_content"],
    [{ ended: true, events_compacted: true, last_seq: 5, cursor: 0 }, "gone"],
  ])("%j → %s", (run, kind) => {
    expect(decideStreamOpen(run).kind).toBe(kind);
  });
});

describe("payload id and input rules", () => {
  it("allows the site default agent (null pin) on run.started", () => {
    const payload = {
      ...EVENT_PAYLOAD_EXAMPLES["run.started"],
      agent_id: null,
      agent_version: null,
    };
    expect(parseEventPayload("run.started", payload)).toEqual(payload);
  });

  it("records the draft revision of a builder test run (KOBE-85)", () => {
    const payload = {
      ...EVENT_PAYLOAD_EXAMPLES["run.started"],
      agent_version: null,
      draft_revision: 4,
    };
    expect(parseEventPayload("run.started", payload)).toEqual(payload);
    expect(() => parseEventPayload("run.started", { ...payload, draft_revision: 0 })).toThrow();
  });

  it("says where run.started's model came from (KOBE-44), from a closed set", () => {
    const base = { ...EVENT_PAYLOAD_EXAMPLES["run.started"], model: "smart" };
    for (const model_source of ["agent", "thread", "default"]) {
      expect(parseEventPayload("run.started", { ...base, model_source })).toMatchObject({
        model_source,
      });
    }
    expect(() => parseEventPayload("run.started", { ...base, model_source: "user" })).toThrow();
  });

  it("requires uuids for Kaiju ids", () => {
    const payload = { ...EVENT_PAYLOAD_EXAMPLES["run.queued"], thread_id: "thr_1" };
    expect(() => parseEventPayload("run.queued", payload)).toThrow();
  });

  it("applies tool-input rules to tool.call and approval.requested", () => {
    for (const input of [{ n: 2 ** 53 }, { s: "a\u0000b" }, JSON.parse('{"__proto__":{"x":1}}')]) {
      expect(() =>
        parseEventPayload("tool.call", { ...EVENT_PAYLOAD_EXAMPLES["tool.call"], input }),
      ).toThrow();
      expect(() =>
        parseEventPayload("approval.requested", {
          ...EVENT_PAYLOAD_EXAMPLES["approval.requested"],
          input,
        }),
      ).toThrow();
    }
  });

  it("requires a cause on approval.resolved", () => {
    const { cause: _cause, ...rest } = EVENT_PAYLOAD_EXAMPLES["approval.resolved"];
    expect(() => parseEventPayload("approval.resolved", rest)).toThrow();
    expect(
      parseEventPayload("approval.resolved", {
        ...rest,
        decision: "expired",
        cause: "run_cancelled",
      }).cause,
    ).toBe("run_cancelled");
  });
});

describe("in-memory event log fake", () => {
  it("assigns per-run gapless seq and replays after a cursor", () => {
    const log = createInMemoryEventLog(() => new Date("2026-10-01T22:00:00Z"));
    log.append("r1", "run.started", EVENT_PAYLOAD_EXAMPLES["run.started"]);
    log.append("r2", "run.started", EVENT_PAYLOAD_EXAMPLES["run.started"]);
    log.append("r1", "text.delta", EVENT_PAYLOAD_EXAMPLES["text.delta"]);
    expect(log.readAfter("r1", 0).map((e) => e.seq)).toEqual([1, 2]);
    expect(log.readAfter("r1", 1).map((e) => e.type)).toEqual(["text.delta"]);
    expect(log.readAfter("r2", 0)).toHaveLength(1);
  });

  it("validates payloads and notifies subscribers", () => {
    const log = createInMemoryEventLog();
    const seen: number[] = [];
    const off = log.subscribe("r", (e) => seen.push(e.seq));
    log.append("r", "sandbox.waking", { reason: "hibernated" });
    off();
    log.append("r", "sandbox.waking", { reason: "first_start" });
    expect(seen).toEqual([1]);
    expect(() => log.append("r", "sandbox.waking", { reason: "nope" } as never)).toThrow();
  });
});

describe("events recorded before the site rename (KOBE-256)", () => {
  it("still parses the install scope and the install policy names in stored events", () => {
    const stopped = EVENT_PAYLOAD_SCHEMAS["run.budget_stopped"];
    expect(stopped.parse({ scope: "site", message: "Site budget reached" }).scope).toBe("site");
    expect(stopped.parse({ scope: "install", message: "Site budget reached" }).scope).toBe(
      "install",
    );
    const denied = EVENT_PAYLOAD_EXAMPLES["policy.denied"];
    const old = {
      ...denied,
      reasons: [{ code: "install_deny_rule", stage: "install_deny", message: "No." }],
    };
    expect(EVENT_PAYLOAD_SCHEMAS["policy.denied"].safeParse(old).success).toBe(true);
  });
});

/** KOBE-542 (CT13): every leaf move tells the thread's streams where the leaf is now. */
describe("thread.updated leaf_entry_id", () => {
  const schema = EVENT_PAYLOAD_SCHEMAS["thread.updated"];
  const old = { thread_id: EXAMPLE_IDS.thread, title: "Quarterly numbers" };

  it("parses an old event without it", () => {
    expect(schema.parse(old)).toEqual(old);
  });

  it("parses both a title and the leaf", () => {
    const moved = { ...old, leaf_entry_id: "a1b2c3d4" };
    expect(schema.parse(moved)).toEqual(moved);
  });

  it("parses a leaf-only update (title unchanged, the thread may be untitled)", () => {
    const leafOnly = { thread_id: EXAMPLE_IDS.thread, leaf_entry_id: "a1b2c3d4" };
    expect(schema.parse(leafOnly)).toEqual(leafOnly);
  });

  it("refuses an update with neither a title nor a leaf", () => {
    expect(schema.safeParse({ thread_id: EXAMPLE_IDS.thread }).success).toBe(false);
  });

  it("refuses an empty or non-string leaf and unknown keys", () => {
    for (const leaf_entry_id of ["", 42, null]) {
      expect(schema.safeParse({ ...old, leaf_entry_id }).success).toBe(false);
    }
    expect(schema.safeParse({ ...old, leaf: "a1" }).success).toBe(false);
  });
});
