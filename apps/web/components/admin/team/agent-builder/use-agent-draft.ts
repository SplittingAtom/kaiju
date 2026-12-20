"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ApiError } from "../../../../lib/api/client";
import { browserEventSource, type EventSourceFactory } from "../../../../lib/chat/stream";
import {
  agentDraftChangesUrl,
  listAgentDraftRevisions,
  type AgentDraftRevisions,
  type DraftTarget,
} from "../../../../lib/agents/draft-api";
import {
  followAgentDraftChanges,
  type AgentDraftChange,
} from "../../../../lib/agents/draft-changes";

/**
 * Where the editor opens the live stream (tests give a fake). Null: no live stream; the default
 * is the browser's EventSource where there is one.
 */
export const AgentDraftEventsContext = createContext<EventSourceFactory | null | undefined>(
  undefined,
);

function useEventFactory(): EventSourceFactory | null {
  const given = useContext(AgentDraftEventsContext);
  if (given !== undefined) return given;
  return typeof EventSource === "undefined" ? null : browserEventSource;
}

export interface AgentDraftView {
  /** The kept revisions and held changes, or null until read. */
  readonly data: AgentDraftRevisions | null;
  readonly error: ApiError | null;
  /** The stream's latest message, or null before the first. */
  readonly live: AgentDraftChange | null;
}

/**
 * An agent draft's revisions, held changes and live changes (KOBE-1031, spec 5.2): read on open
 * and again whenever the draft's revision, its held changes, its pending widenings or the
 * holding turn change (the shown revision or the live stream says so).
 */
export function useAgentDraft(target: DraftTarget | null, shownRev: number | null): AgentDraftView {
  const factory = useEventFactory();
  const [data, setData] = useState<AgentDraftRevisions | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [live, setLive] = useState<AgentDraftChange | null>(null);
  const url = target ? agentDraftChangesUrl(target) : null;
  const targetRef = useRef(target);
  targetRef.current = target;

  useEffect(() => {
    if (!url || !factory) return;
    return followAgentDraftChanges(url, setLive, factory);
  }, [url, factory]);

  const liveKey = live
    ? `${live.rev}:${live.held_changes}:${live.pending_widenings}:${live.agent_turn}`
    : "";
  useEffect(() => {
    const t = targetRef.current;
    if (!t) return;
    let current = true;
    void listAgentDraftRevisions(t).then((res) => {
      if (!current) return;
      if (res.ok) {
        setData(res.data);
        setError(null);
      } else setError(res.error);
    });
    return () => {
      current = false;
    };
  }, [url, shownRev, liveKey]);

  return { data, error, live };
}
