/**
 * A memory note's tab in the artifact column (KOBE-1053, spec docs/specs/memory-notes-view.md
 * MN-1): a tab of kind `note`, `note:<docId>`, showing one note (a `memory_docs` row, personal or
 * the project's) read through `/v1/memory/:id`, so access and switches are the server's. Like file
 * tabs it is remembered with the thread it was opened from and never collides with an artifact id
 * or another tab kind.
 *
 * Anything outside the artifact column's provider (the chat's Note saved chip, KOBE-1054; the
 * Context viewer, KOBE-1057; the command palette, KOBE-1059) opens one with
 * {@link requestOpenNote}; the column listens.
 */
const PREFIX = "note:";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const noteTabId = (docId: string): string => `${PREFIX}${docId.toLowerCase()}`;

/** The note a tab shows, or null for any other tab id. */
export function noteIdOfTab(id: string): string | null {
  if (!id.startsWith(PREFIX)) return null;
  const docId = id.slice(PREFIX.length);
  return UUID.test(docId) ? docId.toLowerCase() : null;
}

export const isNoteTab = (id: string): boolean => noteIdOfTab(id) !== null;

export const OPEN_NOTE_EVENT = "kaiju:open-note";

export interface OpenNoteRequest {
  readonly docId: string;
}

/** Opens a note's tab beside the conversation on screen (from anywhere in the page). */
export function requestOpenNote(docId: string): void {
  window.dispatchEvent(new CustomEvent<OpenNoteRequest>(OPEN_NOTE_EVENT, { detail: { docId } }));
}

/** Calls `open` for every valid request; returns the unsubscribe. */
export function onOpenNoteRequest(open: (docId: string) => void): () => void {
  const on = (e: Event) => {
    const docId = (e as CustomEvent<Partial<OpenNoteRequest> | null>).detail?.docId;
    if (typeof docId === "string" && UUID.test(docId)) open(docId.toLowerCase());
  };
  window.addEventListener(OPEN_NOTE_EVENT, on);
  return () => window.removeEventListener(OPEN_NOTE_EVENT, on);
}
