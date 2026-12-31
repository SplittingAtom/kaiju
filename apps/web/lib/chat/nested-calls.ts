/**
 * The calls a script made (KOBE-1076, Pi's codemode): shown under the script's own card, never as
 * steps of the answer. Live they come from the run's stream (`tool.call.parent_tool_call_id`);
 * after a reload from the record Pi keeps on the script's result (`message.nestedCalls`: names,
 * inputs, how each ended and how long it took, never the results).
 */
import type { LiveRun, ToolActivity } from "./live";

export interface StoredNestedCall {
  readonly id: string;
  readonly name: string;
  readonly status: "ok" | "error" | "unfinished";
  /** Absent when Pi left a large input out; {@link argumentsBytes} says how large. */
  readonly args?: Readonly<Record<string, unknown>> | undefined;
  readonly argumentsBytes?: number | undefined;
  readonly error?: string | undefined;
  readonly durationMs?: number | undefined;
}

export interface NestedCallRow {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: Readonly<Record<string, unknown>>;
  /** What the card shows as input when the input itself was not kept. */
  readonly argsNote?: string | undefined;
  /** Set once it ended; empty for an old call (its output went to the script only). */
  readonly result?: string | undefined;
  readonly isError?: boolean | undefined;
  readonly durationMs?: number | undefined;
  /** The script (or run) ended before the call did: it never finished. */
  readonly unfinished: boolean;
}

/** Pi records at most this many calls of a script. */
const MAX_NESTED = 256;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const count = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;

/** `message.nestedCalls` of a stored tool result; what can't be read is left out. */
export function parseNestedCalls(value: unknown): readonly StoredNestedCall[] {
  const calls = isRecord(value) ? value.calls : undefined;
  if (!Array.isArray(calls)) return [];
  return calls.slice(0, MAX_NESTED).flatMap((c): StoredNestedCall[] => {
    if (!isRecord(c) || typeof c.id !== "string" || typeof c.name !== "string") return [];
    return [
      {
        id: c.id,
        name: c.name,
        status: c.status === "ok" || c.status === "error" ? c.status : "unfinished",
        ...(isRecord(c.arguments) ? { args: c.arguments } : {}),
        argumentsBytes: count(c.argumentsBytes),
        error: typeof c.error === "string" ? c.error : undefined,
        durationMs: count(c.durationMs),
      },
    ];
  });
}

/** The live calls of `parentId`, in the order they were made. */
export function liveNestedCalls(
  tools: LiveRun["tools"] | undefined,
  parentId: string,
): readonly (readonly [string, ToolActivity])[] {
  if (tools === undefined) return [];
  return Object.entries(tools).filter(([, t]) => t.call?.parent_tool_call_id === parentId);
}

/** Whether the call was made by a script. */
export function isNestedCall(activity: ToolActivity | undefined): boolean {
  return activity?.call?.parent_tool_call_id !== undefined;
}

/**
 * The rows under a script's card: its live calls first (the stream knows results and approvals),
 * completed by the stored record, then stored calls this tab never saw. `ended`: the script or its
 * run is over, so a call without a result never finished (Pi sends no end for it).
 */
export function nestedCallRows(
  parentId: string,
  tools: LiveRun["tools"] | undefined,
  stored: readonly StoredNestedCall[],
  ended: boolean,
): readonly NestedCallRow[] {
  const byId = new Map(stored.map((c) => [c.id, c] as const));
  const live = liveNestedCalls(tools, parentId);
  const seen = new Set(live.map(([id]) => id));
  const rows = live.map(([id, activity]): NestedCallRow => {
    const kept = byId.get(id);
    const input = activity.call?.input as Readonly<Record<string, unknown>> | undefined;
    const trimmed = input === undefined || Object.keys(input).length === 0;
    return {
      toolCallId: id,
      toolName: activity.call?.tool ?? kept?.name ?? "tool",
      ...inputOf(trimmed ? (kept?.args ?? {}) : input, trimmed ? kept : undefined),
      result: activity.result?.preview ?? (kept ? resultOf(kept) : undefined),
      isError: activity.result?.is_error ?? (kept ? kept.status === "error" : undefined),
      durationMs: kept?.durationMs,
      unfinished:
        activity.result === undefined &&
        activity.denied === undefined &&
        (kept ? kept.status === "unfinished" : ended),
    };
  });
  for (const call of stored) {
    if (seen.has(call.id)) continue;
    rows.push({
      toolCallId: call.id,
      toolName: call.name,
      ...inputOf(call.args ?? {}, call),
      result: resultOf(call),
      isError: call.status === "error",
      durationMs: call.durationMs,
      unfinished: call.status === "unfinished",
    });
  }
  return rows;
}

function resultOf(call: StoredNestedCall): string | undefined {
  if (call.status === "unfinished") return undefined;
  return call.status === "error" ? (call.error ?? "") : "";
}

function inputOf(
  args: Readonly<Record<string, unknown>>,
  stored: StoredNestedCall | undefined,
): Pick<NestedCallRow, "args" | "argsNote"> {
  if (stored === undefined || stored.args !== undefined || stored.argumentsBytes === undefined)
    return { args };
  const kb = Math.max(1, Math.round(stored.argumentsBytes / 1024));
  return { args, argsNote: `Input not kept (${kb} KB)` };
}

/** What a member must not have to look for in a long list: open cards, denials, files, apps. */
export function nestedCallStandsOut(activity: ToolActivity | undefined): boolean {
  if (activity === undefined) return false;
  return (
    activity.approvalRequested !== undefined ||
    activity.denied !== undefined ||
    activity.question !== undefined ||
    activity.task !== undefined ||
    activity.result?.app !== undefined ||
    activity.fileEdit !== undefined ||
    activity.fileOpened !== undefined ||
    (activity.elicitations?.length ?? 0) > 0 ||
    activity.egressBlocked.length > 0 ||
    activity.artifacts.length > 0 ||
    activity.files.length > 0
  );
}
