"use client";

import { useCallback, useMemo, useRef, useState, type MouseEvent } from "react";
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

/**
 * Files (KOBE-963, spec §6.3): the Workbench's file tree and editors (the SKILL.md form,
 * references, scripts, assets, evals/cases.yaml), stacked for the column's width. Edits autosave
 * as on the Workbench page; during an agent turn they are saved and held until it ends (SB-10).
 */
export function BuilderFiles({
  editor,
  confirm,
}: {
  readonly editor: DraftEditor;
  readonly confirm: ReturnType<typeof useConfirm>[0];
}) {
  const teamId = useTeamAccess().team.id;
  const { files } = editor;
  const [selected, setSelected] = useState(SKILL_MD);
  const [problem, setProblem] = useState<ApiError | null>(null);
  const [creating, setCreating] = useState<string | null>(null);
  const [folders, setFolders] = useState<readonly string[]>([]);
  const newFileDirty = useRef(false);
  const onNewFileDirty = useCallback((dirty: boolean) => {
    newFileDirty.current = dirty;
  }, []);
  const paths = useMemo(() => files.map((f) => f.path), [files]);
  const emptyFolders = useMemo(
    () => folders.filter((f) => !paths.some((p) => p.startsWith(`${f}/`))),
    [folders, paths],
  );

  const show = (path: string) => {
    setCreating(null);
    setSelected(path);
    setProblem(null);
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
        <FilePane editor={editor} path={selected} onRemove={remove} />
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
