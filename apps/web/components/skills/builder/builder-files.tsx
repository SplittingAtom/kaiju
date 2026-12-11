"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { ApiError } from "../../../lib/api/client";
import { SKILL_MD } from "../../../lib/skills/skill-md";
import { useTeamAccess } from "../../admin/console-context";
import { ErrorNotice } from "../../admin/error-notice";
import { eventTrigger, type useConfirm } from "../../ui/console";
import { FilePane } from "../draft-editor-page";
import { DraftManifest } from "../draft-manifest";
import { FileTree } from "../file-tree";
import { NewFileEditor } from "../new-file-editor";
import type { DraftEditor } from "../use-draft-editor";
import { SelectAndAsk, selectionIn, type Ask, type FileSelection } from "./ask-kaiju";

/**
 * Files (KOBE-963, spec §6.3): the Workbench's file tree and editors (the SKILL.md form,
 * references, scripts, assets, evals/cases.yaml), stacked for the column's width. Edits autosave
 * as on the Workbench page; during an agent turn they are saved and held until it ends (SB-10).
 * Beside a conversation, selected text can go to its agent: "Ask Kaiju to change this" (KOBE-964).
 */
export function BuilderFiles({
  editor,
  confirm,
  ask,
}: {
  readonly editor: DraftEditor;
  readonly confirm: ReturnType<typeof useConfirm>[0];
  /** KOBE-964: "Ask Kaiju to change this" on a selection; absent: not offered. */
  readonly ask?: Ask | undefined;
}) {
  const teamId = useTeamAccess().team.id;
  const { files } = editor;
  const [selected, setSelected] = useState(SKILL_MD);
  const [problem, setProblem] = useState<ApiError | null>(null);
  const [creating, setCreating] = useState<string | null>(null);
  const [folders, setFolders] = useState<readonly string[]>([]);
  const [selection, setSelection] = useState<FileSelection | null>(null);
  const newFileDirty = useRef(false);
  const onNewFileDirty = useCallback((dirty: boolean) => {
    newFileDirty.current = dirty;
  }, []);
  const paths = useMemo(() => files.map((f) => f.path), [files]);
  // A selection counts only while its text is still in the file (an agent revision, a live
  // change or typing may have changed it since).
  const fileText = editor.texts[selected];
  const current =
    selection !== null &&
    selection.path === selected &&
    fileText !== undefined &&
    fileText.includes(selection.text)
      ? selection
      : null;
  useEffect(() => {
    if (selection !== null && current === null) setSelection(null);
  }, [selection, current]);
  const emptyFolders = useMemo(
    () => folders.filter((f) => !paths.some((p) => p.startsWith(`${f}/`))),
    [folders, paths],
  );

  const show = (path: string) => {
    setCreating(null);
    setSelected(path);
    setProblem(null);
    setSelection(null);
  };
  const mayLeaveNewFile = async (trigger?: EventTarget | null) =>
    creating === null ||
    !newFileDirty.current ||
    confirm(
      {
        title: "Discard the new file?",
        description: "It isn't saved: what you typed will be lost.",
        confirmLabel: "Discard",
        cancelLabel: "Keep editing",
      },
      trigger,
    );
  const select = async (path: string) => {
    if (!(await mayLeaveNewFile())) return;
    show(path);
    void editor.open(path).then(setProblem);
  };
  const remove = async (e: MouseEvent<HTMLButtonElement>) => {
    const asked = { title: `Delete ${selected}?`, confirmLabel: "Delete" };
    if (!(await confirm(asked, eventTrigger(e)))) return;
    const err = await editor.removeFile(selected);
    setProblem(err);
    if (!err) setSelected(SKILL_MD);
  };

  return (
    <section aria-label="Files" className="flex flex-col gap-3">
      <FileTree
        files={files}
        folders={emptyFolders}
        selected={selected}
        onSelect={(path) => void select(path)}
        onAdd={editor.addFile}
        onCreate={(folder) =>
          void mayLeaveNewFile().then((ok) => ok && setCreating(folder ? `${folder}/` : ""))
        }
        onAddFolder={(folder) => setFolders((fs) => [...fs, folder])}
      />
      <DraftManifest teamId={teamId} editor={editor} onCreated={(path) => void select(path)} />
      {problem && <ErrorNotice error={problem} />}
      {creating === null ? (
        <>
          <div
            onSelect={(e) => {
              const text = selectionIn(e.target);
              // A click that collapses the selection keeps the last one for the button.
              if (text !== "") setSelection({ path: selected, text });
            }}
          >
            <FilePane editor={editor} path={selected} onRemove={remove} />
          </div>
          {ask && (
            <SelectAndAsk
              draft={{ id: editor.draft.id, name: editor.draft.name }}
              selection={current}
              ask={ask}
            />
          )}
        </>
      ) : (
        <NewFileEditor
          key={creating}
          initialPath={creating}
          paths={paths}
          onSave={editor.addFile}
          onSaved={show}
          onDirtyChange={onNewFileDirty}
          onCancel={async (e) => {
            if (await mayLeaveNewFile(eventTrigger(e))) setCreating(null);
          }}
        />
      )}
    </section>
  );
}
