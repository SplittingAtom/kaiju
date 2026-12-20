/**
 * Live changes of one agent draft (KOBE-1030's `agent_draft.changed` stream, used by the shared
 * editor, KOBE-1031; spec 5.2): one EventSource on `<agent>/draft/changes`. Every (re)connect
 * starts with `agent_draft.state` (the catch-up), then `agent_draft.changed` on each new revision,
 * held change, pending widening or agent turn. A draft `gone` for the viewer ends the stream.
 */
import { browserEventSource, type EventSourceFactory } from "../chat/stream";

export const AGENT_DRAFT_EVENTS = ["agent_draft.state", "agent_draft.changed"] as const;

export interface AgentDraftLiveRevision {
  readonly rev: number;
  readonly author: {
    readonly kind: "member" | "agent";
    readonly user_id: string;
    readonly name: string | null;
    readonly run_id: string | null;
  };
  readonly summary: string;
  readonly fields: readonly string[];
  readonly at: string;
  readonly restored_from: number | null;
}

export interface AgentDraftChange {
  readonly agent_id: string;
  readonly rev: number;
  readonly revision: AgentDraftLiveRevision | null;
  readonly agent_turn: boolean;
  readonly held_changes: number;
  readonly pending_widenings: number;
  readonly gone: boolean;
}

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** The message if it has the stream's shape (the server is trusted, but never blindly). */
export function parseAgentDraftChange(data: string): AgentDraftChange | null {
  let v: unknown;
  try {
    v = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const c = v as Record<string, unknown>;
  if (typeof c["agent_id"] !== "string" || !isInt(c["rev"])) return null;
  if (typeof c["agent_turn"] !== "boolean" || typeof c["gone"] !== "boolean") return null;
  if (!isInt(c["held_changes"]) || !isInt(c["pending_widenings"])) return null;
  const r = c["revision"];
  if (r !== null) {
    if (typeof r !== "object" || r === undefined) return null;
    const rev = r as Record<string, unknown>;
    const author = rev["author"] as Record<string, unknown> | null | undefined;
    if (!isInt(rev["rev"]) || typeof rev["summary"] !== "string" || !Array.isArray(rev["fields"]))
      return null;
    if (typeof author !== "object" || author === null) return null;
    if (author["kind"] !== "member" && author["kind"] !== "agent") return null;
  }
  return v as AgentDraftChange;
}

/** Opens the stream; `onChange` hears every valid message. Returns the close function. */
export function followAgentDraftChanges(
  url: string,
  onChange: (change: AgentDraftChange) => void,
  factory: EventSourceFactory = browserEventSource,
): () => void {
  const source = factory(url);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    source.close();
  };
  for (const type of AGENT_DRAFT_EVENTS)
    source.addEventListener(type, (event) => {
      const change = parseAgentDraftChange(event.data);
      if (!change || closed) return;
      onChange(change);
      if (change.gone) close();
    });
  return close;
}
