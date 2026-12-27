"use client";

/**
 * A memory note's editing state (KOBE-1055, spec docs/specs/memory-notes-view.md MN-3): the note
 * as last read through `/v1/memory/:id`, the member's unsaved draft (its text and the version it
 * was based on), and saves, restores and deletes through the memory API, never the file API. A
 * save sends the draft's version as `expected_version`; a 409 reads the note again, so the
 * editor can offer Reload or Keep mine (a save over the newest version, as a new version). The
 * note is read again each time its tab comes back on screen: without a draft the newer version
 * shows, with one the draft stays and the editor says the note changed meanwhile.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiError } from "../../lib/api/client";
import {
  describeMemoryError,
  type MemoryApi,
  type MemoryDocDetail,
  type MemoryTarget,
} from "../../lib/memory/api";
import type { EditDraftStore } from "../../lib/files/editor-state";
import { noteTabId } from "../../lib/memory/note-tabs";
import { fileName } from "../../lib/files/preview";
import { visible } from "../../lib/security/visible";
import { toast } from "../../lib/ui/toast";
import { useDraft, type SaveState } from "../files/editor-save";

export interface NoteDraft {
  readonly text: string;
  /** The version the draft was based on: a save sends it as `expected_version`. */
  readonly base: number;
}

export type SaveOutcome = "saved" | "conflict" | "error";

const asError = (error: ApiError): ApiError => ({ ...error, message: describeMemoryError(error) });

/** Where a save of the note goes: the member's own notes, or the note's project. */
export const targetOf = (note: MemoryDocDetail): MemoryTarget =>
  note.scope === "project" && note.projectId !== null
    ? { scope: "project", projectId: note.projectId }
    : { scope: "user" };

/**
 * The note's draft in the session's file draft store, under the note's tab id (KOBE-1055): the
 * canvas then asks before the tab closes or the page unloads, as for a file, and the
 * draft outlives a remount of the tab. The store's `baseSha256` holds the version as text.
 */
function useStoredDraft(drafts: EditDraftStore, docId: string) {
  const key = noteTabId(docId);
  const stored = useDraft(drafts, key);
  const draft: NoteDraft | null =
    stored === undefined ? null : { text: stored.text, base: Number(stored.baseSha256) };
  const setDraft = (next: NoteDraft | null) =>
    next === null
      ? drafts.clear(key)
      : drafts.set(key, { text: next.text, baseSha256: String(next.base) });
  const latest = (): NoteDraft | null => {
    const d = drafts.get(key);
    return d === undefined ? null : { text: d.text, base: Number(d.baseSha256) };
  };
  return { draft, setDraft, latest };
}

/** Reads the note, and again each time `shown` turns true or `reload` is called. */
function useNoteRead(api: MemoryApi, docId: string, shown: boolean, paused: boolean) {
  const [note, setNote] = useState<MemoryDocDetail | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  const wasShown = useRef(shown);
  useEffect(() => {
    if (shown && !wasShown.current) setReads((n) => n + 1);
    wasShown.current = shown;
  }, [shown]);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  useEffect(() => {
    if (pausedRef.current) return;
    let live = true;
    void api.get(docId).then((res) => {
      if (!live) return;
      if (res.ok) {
        setNote(res.data);
        setReadError(null);
      } else setReadError(describeMemoryError(res.error));
    });
    return () => {
      live = false;
    };
  }, [api, docId, reads]);
  const reread = useCallback(() => setReads((n) => n + 1), []);
  return { note, setNote, readError, reread };
}

export function useNoteEditor(
  api: MemoryApi,
  docId: string,
  shown: boolean,
  drafts: EditDraftStore,
) {
  const [deleted, setDeleted] = useState<number | null>(null);
  const { note, setNote, readError, reread } = useNoteRead(api, docId, shown, deleted !== null);
  const { draft, setDraft, latest } = useStoredDraft(drafts, docId);
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const edit = (next: string) => {
    if (note === null) return;
    const base = draft?.base ?? note.currentVersion;
    setDraft(next === note.content && base === note.currentVersion ? null : { text: next, base });
    setNotice(null);
    if (save.status === "saved") setSave({ status: "idle" });
  };

  const saveAt = async (base: number, text: string): Promise<SaveOutcome> => {
    if (note === null) return "error";
    setSave({ status: "saving" });
    const res = await api.put(targetOf(note), note.path, text, base);
    if (res.ok) {
      setNote(res.data);
      // Keystrokes typed while the save was in flight stay unsaved, based on the new version.
      const now = latest();
      setDraft(
        now === null || now.text === text
          ? null
          : { text: now.text, base: res.data.currentVersion },
      );
      setSave({ status: "saved" });
      setNotice(`Saved as version ${res.data.currentVersion}.`);
      return "saved";
    }
    if (res.error.code === "version_conflict") {
      setSave({ status: "conflict" });
      // Learn the newest version: Keep mine saves over exactly that one.
      const latest = await api.get(docId);
      if (latest.ok) setNote(latest.data);
      return "conflict";
    }
    setSave({ status: "error", error: asError(res.error) });
    return "error";
  };

  /** One call to the API that answers the note (restore, Undo), with its notice. */
  const restoreTo = async (version: number) => {
    setBusy(true);
    const res = await api.restore(docId, version);
    setBusy(false);
    if (!res.ok) {
      setSave({ status: "error", error: asError(res.error) });
      return;
    }
    setDeleted(null);
    setNote(res.data);
    setSave({ status: "idle" });
    setNotice(`Restored version ${version} as version ${res.data.currentVersion}.`);
  };

  return {
    note,
    readError,
    draft,
    save,
    notice,
    busy,
    deleted,
    /** The note moved on since the draft's version (found by a read or a refused save). */
    changedMeanwhile: draft !== null && note !== null && note.currentVersion !== draft.base,
    edit,
    saveDraft: () =>
      draft === null ? Promise.resolve("saved" as const) : saveAt(draft.base, draft.text),
    /** Keep mine: the draft saved over the newest version read, as a new version. */
    keepMine: () =>
      draft === null || note === null
        ? Promise.resolve("saved" as const)
        : saveAt(note.currentVersion, draft.text),
    /** Drops the draft and reads the note again (Reload, Discard). */
    reload: () => {
      setDraft(null);
      setSave({ status: "idle" });
      setNotice(null);
      reread();
    },
    restore: restoreTo,
    remove: async () => {
      if (note === null) return;
      setBusy(true);
      const res = await api.remove(docId);
      setBusy(false);
      if (!res.ok) {
        setSave({ status: "error", error: asError(res.error) });
        return;
      }
      setDraft(null);
      setNotice(null);
      const version = note.currentVersion;
      setDeleted(version);
      // KOBE-1115 TS-5: Deleted, with the Undo the tab already offers, for 8 s.
      toast.success(`Deleted ${visible(fileName(note.path))}.`, {
        id: `kaiju-note-deleted:${docId}`,
        action: { label: "Undo", onClick: () => void restoreTo(version) },
      });
    },
    /** Undo of a delete: the deleted version back as the newest. */
    undoDelete: () => (deleted === null ? Promise.resolve() : restoreTo(deleted)),
  };
}

export type NoteEditorState = ReturnType<typeof useNoteEditor>;
