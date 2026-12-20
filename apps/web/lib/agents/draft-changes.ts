/**
 * Live changes of one agent draft (KOBE-1030's `agent_draft.changed` stream, used by the shared
 * editor, KOBE-1031; spec 5.2): one EventSource on `<agent>/draft/changes`. Every (re)connect
 * starts with `agent_draft.state` (the catch-up), then `agent_draft.changed` on each new revision,
 * held change, pending widening or agent turn. A draft `gone` for the viewer ends the stream.
 */
import {
  AGENT_DRAFT_CHANGE_EVENT_TYPES,
  agentDraftChangeSchema,
  type AgentDraftChange,
} from "@kaiju/protocol";
import "../security/zod-jitless";
import { browserEventSource, type EventSourceFactory } from "../chat/stream";

export const AGENT_DRAFT_EVENTS = AGENT_DRAFT_CHANGE_EVENT_TYPES;
export type { AgentDraftChange };
export type AgentDraftLiveRevision = NonNullable<AgentDraftChange["revision"]>;

/** The message if it has the stream's shape (protocol `agentDraftChangeSchema`). */
export function parseAgentDraftChange(data: string): AgentDraftChange | null {
  let v: unknown;
  try {
    v = JSON.parse(data);
  } catch {
    return null;
  }
  const change = agentDraftChangeSchema.safeParse(v);
  return change.success ? change.data : null;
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
