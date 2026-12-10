"use client";

import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { SkillDraftChange } from "@kaiju/protocol";
import type { DraftClient } from "../../lib/skills/draft-client";
import { followDraftChanges } from "../../lib/skills/draft-changes";
import type { DraftFileInfo, DraftSummary } from "../../lib/skills/drafts-api";
import type { SaveStatus } from "./draft-editor-model";

export interface LiveInput {
  readonly api: DraftClient;
  readonly id: string;
  /** False until the draft has loaded (its revision is known). */
  readonly ready: boolean;
  readonly rev: MutableRefObject<number>;
  readonly pending: MutableRefObject<Map<string, string>>;
  readonly texts: MutableRefObject<Readonly<Record<string, string>>>;
  readonly enqueue: <T>(op: () => Promise<T>) => Promise<T>;
  readonly rescan: () => void;
  readonly setDraft: Dispatch<SetStateAction<DraftSummary | null>>;
  readonly setFiles: Dispatch<SetStateAction<readonly DraftFileInfo[]>>;
  readonly setTexts: Dispatch<SetStateAction<Readonly<Record<string, string>>>>;
  readonly setStatus: Dispatch<SetStateAction<SaveStatus>>;
}

export interface LiveState {
  /** An agent turn holds the draft: edits are saved but apply when it ends (SB-10). */
  readonly agentTurn: boolean;
  /** The newest kept revision the stream reported (KOBE-963: the builder's agent-edit notice). */
  readonly revision: SkillDraftChange["revision"];
  /** Builder edits waiting for the agent's turn to end. */
  readonly queuedEdits: number;
}

export interface DraftState {
  readonly draft: DraftSummary;
  readonly files: readonly DraftFileInfo[];
  readonly texts: Readonly<Record<string, string>>;
}

/** The draft as it is now, with the text of each of `open` that is still a text file. */
export async function readDraftState(
  api: DraftClient,
  id: string,
  open: readonly string[],
): Promise<DraftState | null> {
  const res = await api.get(id);
  if (!res.ok) return null;
  const files = res.data.files;
  const texts: Record<string, string> = {};
  for (const path of open) {
    if (!files.some((f) => f.path === path && f.kind === "text")) continue;
    const text = await api.readText(id, path);
    if (text.ok) texts[path] = text.data;
  }
  return { draft: res.data.draft, files, texts };
}

/**
 * Keeps an open editor in step with changes made elsewhere (KOBE-961, SB-8): the agent's saves,
 * another tab, a co-editor, held edits applied after a turn. A newer revision is read again in the
 * editor's own change queue, so it never races this editor's writes; while this editor has edits
 * not yet written it waits (its next write meets the revision check as before).
 */
export function useDraftLive(input: LiveInput): LiveState {
  const [agentTurn, setAgentTurn] = useState(false);
  const [revision, setRevision] = useState<SkillDraftChange["revision"]>(null);
  const [queuedEdits, setQueuedEdits] = useState(0);
  const latest = useRef(input);
  useEffect(() => {
    latest.current = input;
  });
  const { api, id, ready } = input;

  useEffect(() => {
    const url = api.changesUrl?.(id);
    // No EventSource (an old browser, a test without one): the editor works as before, unlive.
    if (!url || !ready || typeof EventSource === "undefined") return;
    const reload = async (change: SkillDraftChange) => {
      const l = latest.current;
      if (change.rev === l.rev.current || l.pending.current.size > 0) return;
      const read = await readDraftState(l.api, id, Object.keys(l.texts.current));
      if (!read || l.pending.current.size > 0) return;
      l.rev.current = read.draft.rev;
      l.setDraft(read.draft);
      l.setFiles(read.files);
      l.setTexts(read.texts);
      l.rescan();
    };
    return followDraftChanges(url, (change) => {
      if (change.gone) return;
      setAgentTurn(change.agent_turn);
      setRevision(change.revision);
      setQueuedEdits(change.queued_edits);
      const l = latest.current;
      if (!change.agent_turn && change.queued_edits === 0)
        l.setStatus((s) => (s === "held" ? "saved" : s));
      if (change.rev !== l.rev.current) void l.enqueue(() => reload(change));
    });
  }, [api, id, ready]);

  return { agentTurn, revision, queuedEdits };
}
