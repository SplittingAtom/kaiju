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
}

/**
 * Keeps an open editor in step with changes made elsewhere (KOBE-961, SB-8): the agent's saves,
 * another tab, a co-editor, held edits applied after a turn. A newer revision is read again in the
 * editor's own change queue, so it never races this editor's writes; while this editor has edits
 * not yet written it waits (its next write meets the revision check as before).
 */
export function useDraftLive(input: LiveInput): LiveState {
  const [agentTurn, setAgentTurn] = useState(false);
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
      const res = await l.api.get(id);
      if (!res.ok || l.pending.current.size > 0) return;
      const files = res.data.files;
      const open = Object.keys(l.texts.current).filter((p) =>
        files.some((f) => f.path === p && f.kind === "text"),
      );
      const texts: Record<string, string> = {};
      for (const path of open) {
        const text = await l.api.readText(id, path);
        if (text.ok) texts[path] = text.data;
      }
      l.rev.current = res.data.draft.rev;
      l.setDraft(res.data.draft);
      l.setFiles(files);
      l.setTexts(texts);
      l.rescan();
    };
    return followDraftChanges(url, (change) => {
      if (change.gone) return;
      setAgentTurn(change.agent_turn);
      const l = latest.current;
      if (!change.agent_turn && change.queued_edits === 0)
        l.setStatus((s) => (s === "held" ? "saved" : s));
      if (change.rev !== l.rev.current) void l.enqueue(() => reload(change));
    });
  }, [api, id, ready]);

  return { agentTurn };
}
