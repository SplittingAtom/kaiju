"use client";

/**
 * A memory note in the file editor (KOBE-1055, spec docs/specs/memory-notes-view.md MN-3): the
 * same toolbar (Save, History, Delete; Rendered/Raw) and the same CodeMirror Markdown editor as a
 * workspace file, but saves, restores and deletes go through the memory API
 * (`use-note-editor.ts`). A note that changed meanwhile says so, like the file editor's outside
 * change: Reload takes the newest version, Keep mine saves the member's text as a new version over
 * it. A delete shows Undo. Members who may not change the note (a project's readers) get the
 * same view read-only.
 */
import { Trash2Icon, Undo2Icon } from "lucide-react";
import { useState } from "react";
import type { MemoryDocDetail } from "../../lib/memory/api";
import { defaultModeOf, previewOf } from "../../lib/files/preview";
import { FOLD, type ToolGroup } from "../../lib/files/toolbar";
import { ErrorNotice } from "../admin/error-notice";
import { historyAction, saveAction } from "../files/file-editor";
import { viewTool, type ToolbarAction } from "../files/editor-toolbar";
import { FileToolbar } from "../files/file-toolbar";
import { BUTTON, TextModeBody, type TextMode } from "../files/text-modes";
import { NoteHistory, RESTORE_WAITS } from "./note-history";
import type { NoteEditorState } from "./use-note-editor";

export const NOTE_READ_ONLY =
  "You can read this project's notes but not change them: that needs editor or owner.";
export const NOTE_CONFLICT =
  "This note changed since you opened it (the agent, or another save), so nothing was saved.";
export const NOTE_CHANGED =
  "This note changed while you were editing (the agent, or another save). Nothing was replaced.";
const DISCARD_PROMPT = (name: string) => `Discard your unsaved changes to ${name}?`;

function deleteAction(dirty: boolean, busy: boolean, onSelect: () => void): ToolbarAction {
  return {
    id: "delete",
    label: "Delete",
    icon: Trash2Icon,
    tone: "danger",
    fold: FOLD.saveAs,
    disabled: dirty || busy,
    reason: dirty ? RESTORE_WAITS : undefined,
    onSelect,
  };
}

function discardAction(onSelect: () => void): ToolbarAction {
  return {
    id: "discard",
    label: "Discard changes",
    icon: Undo2Icon,
    fold: FOLD.saveAs,
    onSelect,
  };
}

/** Reload or Keep mine, after a refused save or a newer version read while editing. */
function ChangedNotice({
  conflict,
  busy,
  onReload,
  onKeepMine,
}: {
  readonly conflict: boolean;
  readonly busy: boolean;
  onReload(): void;
  onKeepMine(): void;
}) {
  return (
    <div role="alert" className="rounded-md border p-2 text-sm">
      <p>
        {conflict ? NOTE_CONFLICT : NOTE_CHANGED} Reload takes the newest version; Keep mine saves
        yours as a new version.
      </p>
      <div className="mt-1 flex flex-wrap gap-1">
        <button type="button" className={BUTTON} disabled={busy} onClick={onReload}>
          Reload
        </button>
        <button type="button" className={BUTTON} disabled={busy} onClick={onKeepMine}>
          Keep mine
        </button>
      </div>
    </div>
  );
}

export function NoteEditor({
  note,
  name,
  editor,
}: {
  readonly note: MemoryDocDetail;
  /** The note's file name. */
  readonly name: string;
  readonly editor: NoteEditorState;
}) {
  const [mode, setMode] = useState<TextMode>(() => defaultModeOf(note.path));
  const [historyOpen, setHistoryOpen] = useState(false);
  const { draft, save } = editor;
  const canEdit = note.canEdit;
  const dirty = draft !== null;
  const saving = save.status === "saving";
  const saveNow = () => {
    if (canEdit && dirty && !saving) void editor.saveDraft();
  };
  const discard = () => {
    if (window.confirm(DISCARD_PROMPT(name))) editor.reload();
  };
  const file: ToolbarAction[] = canEdit
    ? [
        saveAction(save, dirty, saveNow),
        historyAction(historyOpen, () => setHistoryOpen((o) => !o)),
        ...(dirty ? [discardAction(discard)] : []),
        deleteAction(dirty, editor.busy || saving, () => void editor.remove()),
      ]
    : [];
  const groups: ToolGroup[] = [
    { id: "file", label: "File", tools: file },
    { id: "view", label: "View", tools: [viewTool(mode, setMode)] },
  ];
  const status = dirty ? "Unsaved changes." : (editor.notice ?? "");
  const showChanged = canEdit && (editor.changedMeanwhile || save.status === "conflict");

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2" data-kaiju-note-editor={note.id}>
      <FileToolbar label={`${name} view`} groups={groups} />
      <p role="status" className="text-muted-foreground text-xs empty:hidden">
        {status}
      </p>
      {!canEdit && (
        <p role="note" className="text-muted-foreground text-xs">
          {NOTE_READ_ONLY}
        </p>
      )}
      {save.status === "error" && <ErrorNotice error={save.error} />}
      {showChanged && (
        <ChangedNotice
          conflict={save.status === "conflict"}
          busy={saving}
          onReload={editor.reload}
          onKeepMine={() => void editor.keepMine()}
        />
      )}
      {historyOpen && canEdit ? (
        <NoteHistory
          name={name}
          versions={note.versions}
          current={note.currentVersion}
          dirty={dirty}
          busy={editor.busy}
          onRestore={(v) => void editor.restore(v)}
          onClose={() => setHistoryOpen(false)}
        />
      ) : (
        <div
          data-kaiju-editor-body={mode}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto"
        >
          <TextModeBody
            mode={mode}
            text={draft?.text ?? note.content}
            preview={previewOf(note.path)}
            label={`Edit ${name}`}
            readOnly={!canEdit}
            onChange={editor.edit}
            keys={{ onSave: saveNow }}
          />
        </div>
      )}
    </div>
  );
}

/**
 * What a deleted note's tab shows until it is closed: Undo brings the note back. The deletion
 * itself is announced once, by its toast (KOBE-1115), so this is not a live region.
 */
export function DeletedNote({
  name,
  busy,
  onUndo,
}: {
  readonly name: string;
  readonly busy: boolean;
  onUndo(): void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <p className="m-0">{`${name} is deleted.`}</p>
      <button type="button" className={BUTTON} disabled={busy} onClick={onUndo}>
        Undo
      </button>
    </div>
  );
}
