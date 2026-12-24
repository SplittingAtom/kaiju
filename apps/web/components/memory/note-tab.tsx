/**
 * A memory note in the artifact column (KOBE-1053, spec docs/specs/memory-notes-view.md MN-1):
 * the tab of kind `note` (`lib/memory/note-tabs.ts`), opened from the Files panel's Memory
 * section or a chat link, a sheet on phones like every tab, named by its file. KOBE-1055 (MN-3):
 * the body is the file editor over the memory API (`note-editor.tsx`): members who may change the
 * note edit, save, restore and delete it there; others read it in the same view, read-only.
 * **Edit in My memory** still leads to the notes list. KOBE-1056 (MN-6): **Copy to My files**
 * writes the saved note as an ordinary file (`copy-note.tsx`). Read through `/v1/memory/:id`, so access
 * and switches are the server's; it reads again each time the tab comes back on screen.
 */
import { useEffect, useMemo } from "react";
import { EditDraftStore } from "../../lib/files/editor-state";
import { createFilesApi, type FileEntry, type FilesApi } from "../../lib/files/api";
import { createMemoryApi, type MemoryApi, type MemoryDocDetail } from "../../lib/memory/api";
import { MEMORY_PAGE_HREF } from "../../lib/memory/tabs";
import { visible } from "../../lib/security/visible";
import { fileName } from "../../lib/files/preview";
import { IconAction } from "../shell/icon-action";
import { CopyNoteNotice, useCopyNote } from "./copy-note";
import { DeletedNote, NoteEditor } from "./note-editor";
import { useNoteEditor } from "./use-note-editor";

/** The words for a note's group, as the Files panel names it. */
export const noteGroupLabel = (scope: MemoryDocDetail["scope"]): string =>
  scope === "project" ? "Project notes" : "My notes";

export function NoteTabContent({
  teamId,
  docId,
  titleId,
  shown,
  onTitle,
  api: given,
  filesApi: givenFiles,
  onOpenFile,
  drafts: givenDrafts,
}: {
  readonly teamId: string;
  readonly docId: string;
  /** The column's label for this tab (the `aside` is labelled by it). */
  readonly titleId: string;
  /** The tab is the active one: each time it becomes so, the note is read again. */
  readonly shown: boolean;
  readonly onTitle: (title: string) => void;
  readonly api?: MemoryApi | undefined;
  readonly filesApi?: FilesApi | undefined;
  /** Opens a file of My files in the artifact column (the copy's Open). Absent: no Open. */
  readonly onOpenFile?: ((entry: FileEntry) => void) | undefined;
  /**
   * Where the unsaved draft lives: the session's file draft store in the app (its guards ask
   * before the tab closes or the page unloads); a store of its own otherwise.
   */
  readonly drafts?: EditDraftStore | undefined;
}) {
  const api = useMemo(() => given ?? createMemoryApi(teamId), [given, teamId]);
  const files = useMemo(() => givenFiles ?? createFilesApi(teamId), [givenFiles, teamId]);
  const copy = useCopyNote(api, files);
  const ownDrafts = useMemo(() => new EditDraftStore(), []);
  const editor = useNoteEditor(api, docId, shown, givenDrafts ?? ownDrafts);
  const { note, readError, deleted } = editor;
  const name = note !== null ? visible(fileName(note.path)) : "Note";
  useEffect(() => {
    if (note !== null) onTitle(name);
  }, [note, name, onTitle]);

  return (
    <>
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="m-0 truncate text-sm font-medium">
            {name}
          </h2>
          {note !== null && deleted === null && (
            <p className="text-muted-foreground m-0 truncate text-xs">
              {`${noteGroupLabel(note.scope)} · ${visible(note.path)} · version ${note.currentVersion}`}
            </p>
          )}
        </div>
        {note !== null && deleted === null && (
          <IconAction
            command="copy-note-to-files"
            shortcut={null}
            size="sm"
            disabled={copy.state.kind === "working"}
            onClick={() => void copy.start(docId)}
          />
        )}
        <IconAction
          command="my-memory"
          label="Edit in My memory"
          href={`${MEMORY_PAGE_HREF}?tab=notes`}
          shortcut={null}
          size="sm"
        />
      </header>
      {copy.state.kind !== "idle" && (
        <div className="border-b p-2">
          <CopyNoteNotice
            state={copy.state}
            onReplace={(path) => void copy.replace(path)}
            onClose={copy.close}
            onOpenFile={onOpenFile}
          />
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col overflow-auto p-3" data-kaiju-note={docId}>
        {readError !== null && (
          <p role="alert" className="text-destructive m-0 mb-2 text-sm">
            {readError}
          </p>
        )}
        {note === null ? (
          readError === null && <p role="status">Loading the note…</p>
        ) : deleted !== null ? (
          <DeletedNote name={name} busy={editor.busy} onUndo={() => void editor.undoDelete()} />
        ) : (
          <NoteEditor note={note} name={name} editor={editor} />
        )}
      </div>
    </>
  );
}
