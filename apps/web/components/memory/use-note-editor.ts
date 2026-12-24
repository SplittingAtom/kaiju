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
import type { SaveState } from "../files/editor-save";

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

/** Asks before the page unloads while the note has unsaved changes. */
function useUnloadGuard(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [dirty]);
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

export function useNoteEditor(api: MemoryApi, docId: string, shown: boolean) {
  const [deleted, setDeleted] = useState<number | null>(null);
  const { note, setNote, readError, reread } = useNoteRead(api, docId, shown, deleted !== null);
  const [draft, setDraft] = useState<NoteDraft | null>(null);
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useUnloadGuard(draft !== null);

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
      setDraft((d) =>
        d === null || d.text === text ? null : { text: d.text, base: res.data.currentVersion },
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
      setDeleted(note.currentVersion);
    },
    /** Undo of a delete: the deleted version back as the newest. */
    undoDelete: () => (deleted === null ? Promise.resolve() : restoreTo(deleted)),
  };
}

export type NoteEditorState = ReturnType<typeof useNoteEditor>;
