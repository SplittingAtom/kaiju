/**
 * What a run's Kaiju Event Stream (spec §6.2, KOBE-31) adds on top of the committed entry tree: the
 * text still streaming, tool activity, notices, and how the run ended. Pure and immutable: every
 * function returns a new state. Events with `seq <= lastSeq` are dropped (duplicates across
 * reconnects), so replaying a stream from 0 after a refresh rebuilds exactly the same state.
 *
 * Deltas carry a stream-local `message_id`; `entry.committed` binds it to the durable entry, after
 * which the entry is the record and the live copy is dropped (contracts decision).
 */
import type { KaijuEvent, KaijuEventPayload } from "@kaiju/protocol";
import type { ToolQuestion } from "./agent-question";
import { messageContextTokens } from "./context-usage";
import {
  observeOffset,
  toolClockOnEvent,
  type RunClock,
  type ToolClock,
  type ToolClockEvent,
} from "./tool-clock";

type Payload<T extends KaijuEvent["type"]> = KaijuEventPayload<T>;

export type LivePart =
  | { readonly kind: "text" | "reasoning"; readonly contentIndex: number; readonly text: string }
  | { readonly kind: "tool"; readonly toolCallId: string };

export interface LiveMessage {
  readonly messageId: string;
  readonly parts: readonly LivePart[];
}

/** A tool call's blocked host, with the event's server time (KOBE-609: newer than old decisions). */
export type ToolEgressBlock = Payload<"egress.blocked"> & { readonly blockedAt?: string };

/**
 * One connector input request on a tool call (KOBE-986): the card (`elicitation.requested`) and
 * how it was answered (`elicitation.resolved`). A `resolved` alone is a request Kaiju or a rule
 * answered without showing a card.
 */
export interface ToolElicitation {
  readonly elicitationId: string;
  readonly requested?: Payload<"elicitation.requested"> | undefined;
  readonly resolved?: Payload<"elicitation.resolved"> | undefined;
}

/** At most this many input requests (rounds) are kept per tool call, the newest. */
export const MAX_ELICITATIONS = 8;

/** Everything the stream said about one tool call (the card renders it; KOBE-37/54/55 add more). */
export interface ToolActivity {
  readonly call?: Payload<"tool.call"> | undefined;
  readonly result?: Payload<"tool.result"> | undefined;
  /** The connector's latest progress report while the call runs (KOBE-985). */
  readonly progress?: Payload<"tool.progress"> | undefined;
  /** The connector answered with a long-running task, parked by the server (KOBE-987). */
  readonly task?: Payload<"tool.task"> | undefined;
  readonly denied?: Payload<"policy.denied"> | undefined;
  /** One of the member's remembered approvals let it run without asking (KOBE-289). */
  readonly ruleApplied?: Payload<"policy.rule_applied"> | undefined;
  readonly egressBlocked: readonly ToolEgressBlock[];
  readonly approvalRequested?: Payload<"approval.requested"> | undefined;
  readonly approvalResolved?: Payload<"approval.resolved"> | undefined;
  /** The connector's requests for the member's input, in order (KOBE-986). */
  readonly elicitations?: readonly ToolElicitation[] | undefined;
  /** `ask_user`'s card and how it ended (KOBE-1171): one per call. */
  readonly question?: ToolQuestion | undefined;
  readonly artifacts: readonly (Payload<"artifact.created"> | Payload<"artifact.updated">)[];
  readonly files: readonly Payload<"file.shared">[];
  /** A `propose_file_edit` proposal the server recorded (KOBE-463): the card's Review. */
  readonly fileEdit?: Payload<"file.edit_proposed"> | undefined;
  /** `open_file` opened this workspace file for the run owner (KOBE-484): the card's Open again. */
  readonly fileOpened?: Payload<"file.opened"> | undefined;
  /** Call, approval-wait and result times by the server's clock (KOBE-871: the live counter). */
  readonly clock?: ToolClock | undefined;
}

/** Run-level happenings shown beside the conversation (not tied to a tool call). */
export type RunNotice = Extract<
  KaijuEvent,
  {
    type:
      | "context.omitted"
      | "egress.blocked"
      | "steer.applied"
      | "memory.updated"
      | "artifact.created"
      | "artifact.updated"
      | "file.shared";
  }
>;

export type TerminalEvent = Extract<
  KaijuEvent,
  { type: "run.completed" | "run.failed" | "run.interrupted" | "run.budget_stopped" }
>;

/** An entry `entry.committed` delivered (the thread store adds it to the tree). */
export interface CommittedEntry {
  readonly entryId: string;
  readonly parentId: string | null;
  readonly type: string;
  /** Absent when the server stored it by `blob_ref` (over 64 KB). */
  readonly payload: Readonly<Record<string, unknown>> | undefined;
  /** The streamed message it finalises (assistant messages only). */
  readonly messageId?: string | undefined;
}

export interface LiveRun {
  readonly runId: string;
  readonly lastSeq: number;
  readonly started: boolean;
  /** From `run.started`: when it started and the model alias it uses (the steering panel, CE10). */
  readonly startedAt?: string | undefined;
  readonly model?: string | undefined;
  /** `sandbox.waking` until the first sign of work (D14 "Waking your sandbox…"). */
  readonly waking?: Payload<"sandbox.waking">["reason"] | undefined;
  readonly terminal?: TerminalEvent | undefined;
  /** Entries this run committed, in order. */
  readonly committed: readonly string[];
  /** The run's prompt is in the tree (its first committed user message). */
  readonly promptCommitted: boolean;
  /**
   * Prompt tokens (input + cache read + cache write) of this run's newest assistant message, its
   * usage as Pi ended it: the context gauge's live value (CE14, KOBE-211). Absent until one commits
   * with usage; null after a compaction entry, until the next message says the new size.
   */
  readonly contextTokens?: number | null | undefined;
  /** Message ids already bound to entries (later deltas for them are ignored); O(1) lookups. */
  readonly bound: Readonly<Record<string, true>>;
  readonly messages: readonly LiveMessage[];
  readonly tools: Readonly<Record<string, ToolActivity>>;
  readonly notices: readonly RunNotice[];
  /** `thread.skill_updated` arrived (KOBE-315): the markers have a "Skill updated" row to show. */
  readonly skillsUpdated?: boolean | undefined;
  /**
   * Skill drafts the agent created on this run (`skill.draft_saved` with `created`, KOBE-963):
   * each opens its builder beside the chat once.
   */
  readonly skillDraftsCreated?: readonly string[] | undefined;
  /**
   * Agent drafts the agent created on this run (`agent.draft_saved` with status `created`,
   * KOBE-1035): each opens its builder tab beside the chat once.
   */
  readonly agentDraftsCreated?: readonly string[] | undefined;
  /** What the events said about this browser's clock against the server's (KOBE-871). */
  readonly clock?: RunClock | undefined;
}

export function newLiveRun(runId: string): LiveRun {
  return {
    runId,
    lastSeq: 0,
    started: false,
    committed: [],
    promptCommitted: false,
    bound: {},
    messages: [],
    tools: {},
    notices: [],
  };
}

/** At most this many notices, blocked domains, artifacts and files are kept per run or tool call. */
export const MAX_ITEMS = 50;

/** Appends unless an item with the same key is there; keeps the newest MAX_ITEMS. */
function addCapped<T>(list: readonly T[], item: T, key: (x: T) => string): readonly T[] {
  const k = key(item);
  if (list.some((x) => key(x) === k)) return list;
  const next = [...list, item];
  return next.length > MAX_ITEMS ? next.slice(next.length - MAX_ITEMS) : next;
}

const NO_TOOL: ToolActivity = { egressBlocked: [], artifacts: [], files: [] };

function withTool(
  run: LiveRun,
  toolCallId: string,
  change: (tool: ToolActivity) => ToolActivity,
): LiveRun {
  return {
    ...run,
    tools: { ...run.tools, [toolCallId]: change(run.tools[toolCallId] ?? NO_TOOL) },
  };
}

/** Adds or completes one input request of a tool call, keeping the newest MAX_ELICITATIONS. */
function withElicitation(
  tool: ToolActivity,
  id: string,
  change: Partial<Omit<ToolElicitation, "elicitationId">>,
): ToolActivity {
  const list = tool.elicitations ?? [];
  const known = list.some((e) => e.elicitationId === id);
  const next = known
    ? list.map((e) => (e.elicitationId === id ? { ...e, ...change } : e))
    : [...list, { elicitationId: id, ...change }];
  return { ...tool, elicitations: next.slice(-MAX_ELICITATIONS) };
}

function upsertMessage(
  run: LiveRun,
  messageId: string,
  change: (parts: readonly LivePart[]) => readonly LivePart[],
): LiveRun {
  // The streaming message is the last one: searching from the end keeps a delta O(1).
  const index = run.messages.findLastIndex((m) => m.messageId === messageId);
  if (index === -1)
    return { ...run, messages: [...run.messages, { messageId, parts: change([]) }] };
  const messages = run.messages.map((m, i) => (i === index ? { ...m, parts: change(m.parts) } : m));
  return { ...run, messages };
}

function appendDelta(run: LiveRun, event: KaijuEvent<"text.delta" | "reasoning.delta">): LiveRun {
  const { message_id: messageId, content_index: contentIndex, delta } = event.payload;
  if (run.bound[messageId]) return run;
  const kind = event.type === "text.delta" ? "text" : "reasoning";
  return upsertMessage(run, messageId, (parts) => {
    const at = parts.findLastIndex(
      (p) => p.kind === kind && "contentIndex" in p && p.contentIndex === contentIndex,
    );
    if (at === -1) return [...parts, { kind, contentIndex, text: delta }];
    return parts.map((p, i) => (i === at && p.kind === kind ? { ...p, text: p.text + delta } : p));
  });
}

function addToolCall(run: LiveRun, payload: Payload<"tool.call">): LiveRun {
  const withCall = withTool(run, payload.tool_call_id, (t) => ({ ...t, call: payload }));
  // KOBE-1076: a script's call shows under the script's card (`nested-calls.ts`), not as a step.
  if (payload.parent_tool_call_id !== undefined) return withCall;
  const messageId = payload.message_id ?? `tool:${payload.tool_call_id}`;
  if (withCall.bound[messageId]) return withCall;
  return upsertMessage(withCall, messageId, (parts) =>
    parts.some((p) => p.kind === "tool" && p.toolCallId === payload.tool_call_id)
      ? parts
      : [...parts, { kind: "tool", toolCallId: payload.tool_call_id }],
  );
}

function toolCallIdsOf(payload: Readonly<Record<string, unknown>> | undefined): Set<string> {
  const ids = new Set<string>();
  const message = payload?.message as { content?: unknown } | undefined;
  if (!Array.isArray(message?.content)) return ids;
  for (const part of message.content as unknown[]) {
    const p = part as { type?: unknown; id?: unknown } | null;
    if (p?.type === "toolCall" && typeof p.id === "string") ids.add(p.id);
  }
  return ids;
}

function isUserMessage(payload: Readonly<Record<string, unknown>> | undefined): boolean {
  return (payload?.message as { role?: unknown } | undefined)?.role === "user";
}

function commit(run: LiveRun, payload: Payload<"entry.committed">): LiveRun {
  const entryPayload = payload.payload as Readonly<Record<string, unknown>> | undefined;
  const committedTools = toolCallIdsOf(entryPayload);
  const bound =
    payload.message_id === undefined
      ? run.bound
      : { ...run.bound, [payload.message_id]: true as const };
  const messages = run.messages
    .filter((m) => m.messageId !== payload.message_id)
    .map((m) => ({
      ...m,
      parts: m.parts.filter((p) => p.kind !== "tool" || !committedTools.has(p.toolCallId)),
    }))
    .filter((m) => m.parts.length > 0);
  return {
    ...run,
    committed: run.committed.includes(payload.entry_id)
      ? run.committed
      : [...run.committed, payload.entry_id],
    promptCommitted:
      run.promptCommitted || (payload.entry_type === "message" && isUserMessage(entryPayload)),
    contextTokens:
      payload.entry_type === "compaction"
        ? null
        : (messageContextTokens(entryPayload) ?? run.contextTokens),
    bound,
    messages,
  };
}

/** The same domain blocked twice is one notice; any other notice is its own (by seq). */
function noticeKey(event: RunNotice): string {
  return event.type === "egress.blocked" ? `egress:${event.payload.domain}` : `seq:${event.seq}`;
}

function notice(run: LiveRun, event: RunNotice): LiveRun {
  return { ...run, notices: addCapped(run.notices, event, noticeKey) };
}

/** Events that show work started: the "waking" notice goes away. */
const WORK_EVENTS: ReadonlySet<string> = new Set([
  "text.delta",
  "reasoning.delta",
  "tool.call",
  "entry.committed",
]);

function applyOne(run: LiveRun, event: KaijuEvent): LiveRun {
  const next = WORK_EVENTS.has(event.type) ? { ...run, waking: undefined } : run;
  switch (event.type) {
    case "run.queued":
      return next;
    case "run.started":
      return { ...next, started: true, startedAt: event.ts, model: event.payload.model };
    case "sandbox.waking":
      return { ...next, waking: event.payload.reason };
    case "text.delta":
    case "reasoning.delta":
      return appendDelta(next, event);
    case "tool.call":
      return addToolCall(next, event.payload);
    // KOBE-985: the newest progress wins; the card shows it until the result.
    case "tool.progress":
      return withTool(next, event.payload.tool_call_id, (t) => ({ ...t, progress: event.payload }));
    // KOBE-987: the card shows the task's state from the thread's task list from here on.
    case "tool.task":
      return withTool(next, event.payload.tool_call_id, (t) => ({ ...t, task: event.payload }));
    case "tool.result":
      return withTool(next, event.payload.tool_call_id, (t) => ({ ...t, result: event.payload }));
    case "policy.denied":
      return withTool(next, event.payload.tool_call_id, (t) => ({ ...t, denied: event.payload }));
    case "policy.rule_applied":
      return withTool(next, event.payload.tool_call_id, (t) => ({
        ...t,
        ruleApplied: event.payload,
      }));
    case "approval.requested":
      return withTool(next, event.payload.tool_call_id, (t) => ({
        ...t,
        approvalRequested: event.payload,
      }));
    case "approval.resolved":
      return withTool(next, event.payload.tool_call_id, (t) => ({
        ...t,
        approvalResolved: event.payload,
      }));
    // KOBE-986: a connector asks the member for input during the call (several rounds can).
    case "elicitation.requested":
      return withTool(next, event.payload.tool_call_id, (t) =>
        withElicitation(t, event.payload.elicitation_id, { requested: event.payload }),
      );
    case "elicitation.resolved":
      return withTool(next, event.payload.tool_call_id, (t) =>
        withElicitation(t, event.payload.elicitation_id, { resolved: event.payload }),
      );
    case "egress.blocked": {
      const id = event.payload.tool_call_id;
      if (id === undefined) return notice(next, event);
      return withTool(next, id, (t) => ({
        ...t,
        egressBlocked: addCapped(
          t.egressBlocked,
          { ...event.payload, blockedAt: event.ts },
          (b) => b.domain,
        ),
      }));
    }
    case "artifact.created":
    case "artifact.updated": {
      const id = event.payload.tool_call_id;
      if (id === undefined) return notice(next, event);
      return withTool(next, id, (t) => ({
        ...t,
        artifacts: addCapped(t.artifacts, event.payload, (a) => `${a.artifact_id}:${a.version}`),
      }));
    }
    case "file.shared": {
      const id = event.payload.tool_call_id;
      if (id === undefined) return notice(next, event);
      return withTool(next, id, (t) => ({
        ...t,
        files: addCapped(t.files, event.payload, (f) => f.file_id),
      }));
    }
    case "steer.applied":
    case "memory.updated":
      return notice(next, event);
    // KOBE-1044 (OM-2): a run whose items the conversation already showed adds no notice.
    case "context.omitted":
      return event.payload.items.some((i) => i.repeated !== true) ? notice(next, event) : next;
    // KOBE-442: the save_skill_draft card reads the server's record of saves, not the stream.
    // KOBE-963: a draft the run created opens its builder in the canvas.
    case "skill.draft_saved": {
      const id = event.payload.draft_id;
      const known = next.skillDraftsCreated ?? [];
      if (!event.payload.created || known.includes(id)) return next;
      return { ...next, skillDraftsCreated: [...known, id].slice(-MAX_ITEMS) };
    }
    // KOBE-1035: an agent draft the run created opens its builder tab; the card reads the
    // server's record of saves and proposals, not the stream.
    case "agent.draft_saved": {
      const id = event.payload.agent_id;
      const known = next.agentDraftsCreated ?? [];
      if (event.payload.status !== "created" || id === undefined || known.includes(id)) return next;
      return { ...next, agentDraftsCreated: [...known, id].slice(-MAX_ITEMS) };
    }
    // KOBE-463: the server's record of a proposal, on its tool call (the card's Review); after a
    // reload the card reads the same record from the thread's proposal list.
    case "file.edit_proposed":
      return withTool(next, event.payload.tool_call_id, (t) => ({ ...t, fileEdit: event.payload }));
    // KOBE-484: the file `open_file` opened, on its tool call (the controller opens the tab).
    case "file.opened":
      return withTool(next, event.payload.tool_call_id, (t) => ({
        ...t,
        fileOpened: event.payload,
      }));
    // KOBE-464: notebook executions: the notebook panel shows them (KOBE-465, lib/notebooks/executions.ts).
    // KOBE-1171: ask_user's answer card, on its tool call; a `resolved` alone was not shown.
    case "ask.requested":
      return withTool(next, event.payload.tool_call_id, (t) => ({
        ...t,
        question: { ...t.question, requested: event.payload },
      }));
    case "ask.resolved":
      return withTool(next, event.payload.tool_call_id, (t) => ({
        ...t,
        question: { ...t.question, resolved: event.payload },
      }));
    case "notebook.started":
    case "notebook.output":
    case "notebook.finished":
      return next;
    case "entry.committed":
      return commit(next, event.payload);
    case "run.completed":
      // A completed run's messages are all entries now: nothing streamed may linger beside them.
      return { ...next, terminal: event, waking: undefined, messages: [] };
    case "run.failed":
    case "run.interrupted":
    case "run.budget_stopped":
      return { ...next, terminal: event, waking: undefined };
    // Epilogue (KOBE-234): sent after run.completed, so never reaches here (dropped after a
    // terminal below); the controller applies them (KOBE-219 titles, KOBE-222 follow-ups).
    case "thread.updated":
    case "thread.suggestions":
      return next;
    case "thread.skill_updated":
      return { ...next, skillsUpdated: true };
    // KOBE-390: learning-pass events follow the bound run's terminal event, so never reach here;
    // the pass UI (a later ticket) reads them.
    case "memory.pass.progress":
    case "memory.pass.completed":
    case "memory.pass.failed":
      return next;
  }
}

const CLOCK_EVENTS: ReadonlySet<string> = new Set<ToolClockEvent>([
  "tool.call",
  "approval.requested",
  "approval.resolved",
  "tool.result",
]);

/** Moves the tool's clock (KOBE-871) on a call, approval or result event with a readable `ts`. */
function tickToolClock(run: LiveRun, event: KaijuEvent, at: number): LiveRun {
  if (!CLOCK_EVENTS.has(event.type) || !Number.isFinite(at)) return run;
  const id = (event.payload as { readonly tool_call_id: string }).tool_call_id;
  const tool = run.tools[id];
  const clock = toolClockOnEvent(tool?.clock, event.type as ToolClockEvent, at);
  if (tool === undefined || clock === tool.clock) return run;
  return withTool(run, id, (t) => ({ ...t, clock }));
}

/**
 * When the batch arrived by this browser's clock, and where the run's replayed history ends
 * (events above it are live): what the clock offset is learned from (KOBE-871).
 */
export interface Receipt {
  readonly receivedAt: number;
  readonly historySeq?: number | undefined;
}

export interface AppliedEvents {
  readonly run: LiveRun;
  /** Entries delivered by `entry.committed`, in order (not yet deduplicated against the tree). */
  readonly entries: readonly CommittedEntry[];
}

/** Applies events in order, dropping any with `seq <= lastSeq` and anything after a terminal. */
export function applyRunEvents(
  run: LiveRun,
  events: readonly KaijuEvent[],
  receipt?: Receipt,
): AppliedEvents {
  let current = run;
  const entries: CommittedEntry[] = [];
  for (const event of events) {
    if (event.run_id !== run.runId || event.seq <= current.lastSeq) continue;
    if (current.terminal !== undefined) continue;
    const at = Date.parse(event.ts);
    current = { ...tickToolClock(applyOne(current, event), event, at), lastSeq: event.seq };
    if (receipt !== undefined && Number.isFinite(at)) {
      const live = event.seq > (receipt.historySeq ?? Number.POSITIVE_INFINITY);
      current = { ...current, clock: observeOffset(current.clock, receipt.receivedAt - at, live) };
    }
    if (event.type === "entry.committed") {
      entries.push({
        entryId: event.payload.entry_id,
        parentId: event.payload.parent_id,
        type: event.payload.entry_type,
        payload: event.payload.payload as Readonly<Record<string, unknown>> | undefined,
        messageId: event.payload.message_id,
      });
    }
  }
  return { run: current, entries };
}
