"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApiError, ApiResult } from "../../lib/api/client";
import { teamDraftClient, type DraftClient } from "../../lib/skills/draft-client";
import type { DraftFileInfo, DraftSummary } from "../../lib/skills/drafts-api";
import type { ManifestDraftChoice } from "../../lib/skills/manifest-choice";
import { SKILL_MD } from "../../lib/skills/skill-md";
import type { SkillDraftChange } from "@kaiju/protocol";
import type { HeldReplacement, ManifestOutcome, SaveStatus } from "./draft-editor-model";
import { useDraftFileOps } from "./use-draft-file-ops";
import { readDraftState, useDraftLive } from "./use-draft-live";
import { useDraftWriter, useFlushOnLeave } from "./use-draft-writer";
import { useScanPreview, type ScanState } from "./use-scan-preview";

export type { ScanState } from "./use-scan-preview";
export { MANIFEST, SAVE_IDLE_MS, SAVE_MAX_WAIT_MS } from "./draft-editor-model";
export type { HeldReplacement, ManifestOutcome, SaveStatus } from "./draft-editor-model";

/**
 * The Workbench editor's state (KOBE-321, SK11/SK12). Edits autosave: a file is written once its
 * edits pause for {@link SAVE_IDLE_MS}, and at least every {@link SAVE_MAX_WAIT_MS} while typing
 * goes on. Every change of the draft (autosaves, new and deleted files, sharing) runs in one queue,
 * each naming the revision the one before returned, so the editor never conflicts with its own
 * writes (review S4). After a write the scan preview of the new revision is asked for, so lint
 * (computed on every keystroke) and the scan reflect an edit within 2 s. Leaving the editor (an
 * in-app link, the bar, the palette) writes what is pending (review B2); closing the tab asks
 * first. A stale revision (someone else saved) stops autosave until the draft is reloaded.
 * Changes made elsewhere (the agent, another tab, a co-editor) arrive live (KOBE-961,
 * `use-draft-live.ts`); while an agent turn holds the draft, edits are saved but held (`held`).
 */
export interface DraftEditor {
  readonly draft: DraftSummary;
  readonly files: readonly DraftFileInfo[];
  /** Loaded text of the files opened so far (SKILL.md always). */
  readonly texts: Readonly<Record<string, string>>;
  readonly status: SaveStatus;
  readonly error: ApiError | null;
  readonly scan: ScanState;
  /** Changes a text file (autosaved). */
  readonly edit: (path: string, text: string) => void;
  /** Loads a file's text to open it. */
  readonly open: (path: string) => Promise<ApiError | null>;
  /** Adds a text file (empty unless `text` is given), by the same write as an autosave. */
  readonly addFile: (path: string, text?: string) => Promise<ApiError | null>;
  /**
   * Create kaiju.skill.yaml with a model (KOBE-564): the file appears in the tree (open it to
   * read the text); the notice says which model wrote it. Absent where the client offers none.
   */
  readonly createManifest?: (choice: ManifestDraftChoice) => Promise<ManifestOutcome>;
  readonly removeFile: (path: string) => Promise<ApiError | null>;
  /** Shares the draft with the team's Builders and Team admins, or stops (author only). */
  readonly share: (shared: boolean) => Promise<ApiError | null>;
  /** Writes every pending edit now; the revision after them, or null when a write failed. */
  readonly flush: () => Promise<number | null>;
  /** An agent turn holds the draft: edits are saved but apply when it ends (KOBE-961). */
  readonly agentTurn: boolean;
  /** The newest kept revision the live stream reported; null before one arrived (KOBE-963). */
  readonly revision: SkillDraftChange["revision"];
  /** Builder edits held for the agent's turn (anyone's). */
  readonly queuedEdits: number;
  /** The draft revision at which the live stream reported `revision` as the newest; null before. */
  readonly liveRev: number | null;
  /** The member's last held write replaced an earlier held edit of the same path (KOBE-963). */
  readonly replacedHeld: HeldReplacement | null;
  readonly dismissReplaced: () => void;
  /**
   * Undo the newest revision, or put back a kept one (KOBE-963), as of draft revision `at` (the
   * one the member saw: a draft that moved on since is refused, never a different change undone).
   * Refused while edits are unsaved; on success the files are read again. Absent where the client
   * keeps no revisions.
   */
  readonly putBack?: (to: number | "undo", at: number) => Promise<ApiError | null>;
}

/** Undo/restore while edits are unsaved (review H1). */
export const EDITS_PENDING: ApiError = {
  status: 0,
  code: "unsaved_changes",
  message: "Your latest edits are still being saved. Try again once they are.",
};

/** The draft moved on since the revision the member chose to undo or restore from. */
export const MOVED_ON: ApiError = {
  status: 409,
  code: "stale_revision",
  message:
    "The draft changed since this change, so nothing was put back. Look at History for the newest revision, then try again.",
};

export type EditorLoad =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: ApiError }
  | { readonly status: "ready"; readonly editor: DraftEditor };

interface Loaded {
  readonly draft: DraftSummary;
  readonly files: readonly DraftFileInfo[];
  readonly texts: Readonly<Record<string, string>>;
}

async function loadDraft(client: DraftClient, id: string): Promise<ApiResult<Loaded>> {
  const res = await client.get(id);
  if (!res.ok) return res;
  const hasSkillMd = res.data.files.some((f) => f.path === SKILL_MD && f.kind === "text");
  const text = hasSkillMd ? await client.readText(id, SKILL_MD) : null;
  if (text && !text.ok) return text;
  const texts: Record<string, string> = text?.ok ? { [SKILL_MD]: text.data } : {};
  return { ok: true, status: 200, data: { draft: res.data.draft, files: res.data.files, texts } };
}

/**
 * `client`: where the draft lives; the active team's Workbench unless given (a Site draft of a
 * catalog skill, KOBE-495). Pass a stable object (memoized).
 */
export function useDraftEditor(teamId: string, id: string, client?: DraftClient): EditorLoad {
  const api = useMemo(() => client ?? teamDraftClient(teamId), [client, teamId]);
  const [load, setLoad] = useState<
    | { readonly status: "loading" }
    | { readonly status: "error"; readonly error: ApiError }
    | { readonly status: "ready"; readonly loaded: Loaded }
  >({ status: "loading" });

  useEffect(() => {
    let current = true;
    void loadDraft(api, id).then((res) => {
      if (!current) return;
      setLoad(
        res.ok ? { status: "ready", loaded: res.data } : { status: "error", error: res.error },
      );
    });
    return () => {
      current = false;
    };
  }, [api, id]);

  const editor = useEditorState(teamId, id, api, load.status === "ready" ? load.loaded : null);
  if (load.status === "error") return load;
  return load.status === "ready" && editor ? { status: "ready", editor } : { status: "loading" };
}

function useEditorState(
  teamId: string,
  id: string,
  api: DraftClient,
  loaded: Loaded | null,
): DraftEditor | null {
  const [draft, setDraft] = useState<DraftSummary | null>(null);
  const [files, setFiles] = useState<readonly DraftFileInfo[]>([]);
  const [texts, setTexts] = useState<Readonly<Record<string, string>>>({});
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [error, setError] = useState<ApiError | null>(null);
  const [replacedHeld, setReplaced] = useState<HeldReplacement | null>(null);
  const dismissReplaced = useCallback(() => setReplaced(null), []);

  const rev = useRef(0);
  const currentRev = useCallback(() => rev.current, []);
  const scanFn = useCallback(
    (draftId: string, signal: AbortSignal) => api.scan(draftId, signal),
    [api],
  );
  const { scan, rescan } = useScanPreview(teamId, id, currentRev, scanFn);
  const writer = useDraftWriter({
    api,
    id,
    rev,
    rescan,
    setDraft,
    setFiles,
    setStatus,
    setError,
    setReplaced,
  });

  // Adopt a loaded draft once; start its first scan.
  useEffect(() => {
    if (!loaded) return;
    rev.current = loaded.draft.rev;
    setDraft(loaded.draft);
    setFiles(loaded.files);
    setTexts(loaded.texts);
    rescan();
  }, [loaded, rescan]);

  useFlushOnLeave(writer.pending, writer.flush, writer.idleTimer, writer.maxTimer);
  const textsRef = useRef(texts);
  useEffect(() => {
    textsRef.current = texts;
  }, [texts]);
  const { agentTurn, revision, queuedEdits, liveRev } = useDraftLive({
    api,
    id,
    ready: draft !== null,
    rev,
    pending: writer.pending,
    texts: textsRef,
    enqueue: writer.enqueue,
    rescan,
    setDraft,
    setFiles,
    setTexts,
    setStatus,
  });
  const { edit, open, addFile, createManifest, removeFile, share } = useDraftFileOps({
    api,
    id,
    texts,
    rev,
    pending: writer.pending,
    stopped: writer.stopped,
    setDraft,
    setFiles,
    setTexts,
    setStatus,
    schedule: writer.schedule,
    changed: writer.changed,
    change: writer.change,
  });
  const { flush, enqueue, changed, pending } = writer;
  const putBackFn = api.putBack;
  const putBack = useCallback(
    (to: number | "undo", at: number): Promise<ApiError | null> =>
      enqueue(async (): Promise<ApiError | null> => {
        if (!putBackFn) return null;
        // Never write pending edits first (review H1): they would become the newest revision,
        // which an Undo would then take back instead of the change the member saw.
        if (pending.current.size > 0) return EDITS_PENDING;
        const res = await putBackFn(id, at, to);
        if (!res.ok) return res.error.code === "stale_revision" ? MOVED_ON : res.error;
        changed(res.data);
        // The files changed under the editor: read them again (its open texts too).
        const read = await readDraftState(api, id, Object.keys(textsRef.current));
        if (read) {
          rev.current = read.draft.rev;
          setDraft(read.draft);
          setFiles(read.files);
          setTexts(read.texts);
        }
        rescan();
        return null;
      }),
    [enqueue, changed, putBackFn, api, id, rescan, pending],
  );

  if (!draft) return null;
  return {
    draft,
    files,
    texts,
    status,
    error,
    scan,
    edit,
    open,
    addFile,
    ...(createManifest ? { createManifest } : {}),
    removeFile,
    share,
    flush,
    agentTurn,
    revision,
    queuedEdits,
    liveRev,
    replacedHeld,
    dismissReplaced,
    ...(putBackFn ? { putBack } : {}),
  };
}
