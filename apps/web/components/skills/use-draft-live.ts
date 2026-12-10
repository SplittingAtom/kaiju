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
import { changedFiles } from "../../lib/skills/revisions-api";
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
  /** The draft revision the stream last reported (`revision` is the newest kept one there). */
  readonly liveRev: number | null;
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
 * Whether no change since the editor's revision touched `paths`: the kept revisions' file sets
 * (the newest at or before the editor's revision against the newest), by content hash. Unknown
 * (no revisions offered, a read failed, the base squashed away) counts as touched.
 */
async function untouched(l: LiveInput, paths: readonly string[]): Promise<boolean> {
  const res = await l.api.revisions?.(l.id);
  if (!res?.ok) return false;
  const [head] = res.data.revisions;
  const base = res.data.revisions.find((r) => r.rev <= l.rev.current);
  if (!head || !base) return false;
  const changed = new Set(changedFiles(base.files, head.files).map((c) => c.path));
  return paths.every((p) => !changed.has(p));
}

/**
 * Keeps an open editor in step with changes made elsewhere (KOBE-961, SB-8): the agent's saves,
 * another tab, a co-editor, held edits applied after a turn. A newer revision is read again in the
 * editor's own change queue, so it never races this editor's writes. With edits not yet written it
 * is taken in only when it left their files alone (rebased, KOBE-963); a change to the same file
 * waits, and the next write meets the revision check as before (a real conflict).
 */
export function useDraftLive(input: LiveInput): LiveState {
  const [agentTurn, setAgentTurn] = useState(false);
  const [revision, setRevision] = useState<SkillDraftChange["revision"]>(null);
  const [queuedEdits, setQueuedEdits] = useState(0);
  const [liveRev, setLiveRev] = useState<number | null>(null);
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
      if (change.rev === l.rev.current) return;
      // Edits not written yet (KOBE-963 review M4): rebase them when the change left their files
      // alone, so the next autosave names the new revision instead of stopping on a stale one.
      const keep = [...l.pending.current.keys()];
      if (keep.length > 0 && !(await untouched(l, keep))) return;
      const read = await readDraftState(l.api, id, Object.keys(l.texts.current));
      if (!read || [...l.pending.current.keys()].some((p) => !keep.includes(p))) return;
      l.rev.current = read.draft.rev;
      l.setDraft(read.draft);
      l.setFiles(read.files);
      // The member's unsaved text stays on screen for the files they are editing.
      l.setTexts((prev) => {
        const next: Record<string, string> = { ...read.texts };
        for (const path of keep) if (prev[path] !== undefined) next[path] = prev[path];
        return next;
      });
      l.rescan();
    };
    return followDraftChanges(url, (change) => {
      if (change.gone) return;
      setAgentTurn(change.agent_turn);
      setRevision(change.revision);
      setQueuedEdits(change.queued_edits);
      setLiveRev(change.rev);
      const l = latest.current;
      if (!change.agent_turn && change.queued_edits === 0)
        l.setStatus((s) => (s === "held" ? "saved" : s));
      if (change.rev !== l.rev.current) void l.enqueue(() => reload(change));
    });
  }, [api, id, ready]);

  return { agentTurn, revision, queuedEdits, liveRev };
}
