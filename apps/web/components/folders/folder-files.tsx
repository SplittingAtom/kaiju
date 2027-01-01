"use client";

import { WORKSPACE_FOLDER_PLACEHOLDER } from "@kaiju/protocol";
import { DownloadIcon, Trash2Icon } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { formatBytes } from "../../lib/files/format";
import { saveBytes } from "../../lib/files/save";
import { wordedFolder } from "../../lib/folders/api";
import type { Project, ProjectFile } from "../../lib/projects/api";
import type { ApiResult } from "../../lib/api/client";
import { ErrorNotice, PageMutationStatus } from "../admin/error-notice";
import { DateTime, ResourceView } from "../admin/parts";
import { useFocusAfterRemoval } from "../admin/use-focus-after-removal";
import { useResource } from "../admin/use-resource";
import { useProjectMutation } from "../projects/use-project-mutation";
import { useCommitsApi, useProjectsApi, useRoster } from "../projects/use-projects";
import {
  Button,
  EntityPanel,
  Field,
  IconButton,
  ListEmpty,
  ListHeading,
  RowActions,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  TextInput,
  eventTrigger,
  useConfirm,
  useEntityPanel,
} from "../ui/console";
import { useFoldersApi } from "./use-folders";

/** The list's heading: focus lands here when a delete empties the list. */
const HEADING = "folder-files";

/** An empty folder is kept by a file that is not one to show (KOBE-1133). */
const isPlaceholder = (path: string) =>
  path.slice(path.lastIndexOf("/") + 1) === WORKSPACE_FOLDER_PLACEHOLDER;

/**
 * A shared folder's files (KOBE-1204): everyone in the workspace reads and downloads them; editors
 * add and delete, and each change is saved as a version at once.
 */
export function FolderFiles({
  folder,
  canEdit,
}: {
  readonly folder: Project;
  readonly canEdit: boolean;
}) {
  const projects = useProjectsApi();
  const commits = useCommitsApi();
  const api = useFoldersApi();
  const { state, reload } = useResource(async () => {
    const res = await projects.files(folder.id);
    return res.ok ? { ...res, data: res.data.filter((f) => !isPlaceholder(f.path)) } : res;
  });
  const roster = useRoster();
  const mutation = useProjectMutation();
  const picker = useRef<HTMLInputElement>(null);
  const [into, setInto] = useState("");
  const [confirm, confirmDialog] = useConfirm();
  const panel = useEntityPanel<never>();
  const focus = useFocusAfterRemoval(
    state.status === "ready" ? state.data.map((f) => f.id) : null,
    HEADING,
  );
  const add = canEdit ? { addLabel: "Add files", onAdd: openAdd } : {};

  function openAdd(opener: HTMLElement | null) {
    mutation.clear();
    setInto("");
    panel.create(opener);
  }

  async function upload(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const files = [...(picker.current?.files ?? [])];
    const [first] = files;
    if (first === undefined) return;
    const done = await mutation.run(
      async () => wordedFolder(await api.addFiles(folder.id, files, into)),
      () => (files.length === 1 ? `Added ${first.name}.` : `Added ${files.length} files.`),
    );
    if (done) {
      panel.close();
      reload();
    }
  }

  /** The file as it is in the folder's latest version. */
  async function readLatest(path: string): Promise<ApiResult<Uint8Array>> {
    const history = await commits.history(folder.id);
    if (!history.ok) return history;
    return commits.downloadAt(folder.id, history.data.commits[0]?.seq ?? 0, path);
  }

  async function download(file: ProjectFile) {
    await mutation.run(
      () => readLatest(file.path),
      (bytes) => {
        saveBytes(file.path.slice(file.path.lastIndexOf("/") + 1), bytes);
        return `Downloaded ${file.path}.`;
      },
    );
  }

  async function remove(file: ProjectFile, index: number, trigger: HTMLElement | null) {
    const yes = await confirm(
      {
        title: `Delete ${file.path} for everyone?`,
        description: "You can restore it from History.",
        confirmLabel: "Delete file",
      },
      trigger,
    );
    if (!yes) return;
    const done = await mutation.run(
      async () => wordedFolder(await api.deleteFile(folder.id, file)),
      () => `Deleted ${file.path}.`,
    );
    if (done) {
      focus.removed(file.id, index);
      reload();
    }
  }

  return (
    <section aria-labelledby={HEADING} className="mt-6">
      <ListHeading
        id={HEADING}
        title="Files"
        count={state.status === "ready" ? state.data.length : null}
        {...add}
        addRef={panel.addRef}
        description="Everyone in the workspace can read these files. A change is saved as a version at once."
      />
      <PageMutationStatus error={mutation.error} notice={mutation.notice} panelOpen={panel.open} />
      <ResourceView state={state} label="files">
        {(files) =>
          files.length === 0 ? (
            <ListEmpty title="No files yet." {...add} />
          ) : (
            <div ref={focus.container}>
              <Table caption="Files in this folder" hideCaption>
                <TableHead>
                  <TableRow>
                    <TableHeader>File</TableHeader>
                    <TableHeader numeric>Size</TableHeader>
                    <TableHeader>Saved by</TableHeader>
                    <TableHeader>Saved</TableHeader>
                    <TableHeader>
                      <span className="sr-only">Actions</span>
                    </TableHeader>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {files.map((f, index) => (
                    <TableRow key={f.id}>
                      <TableRowHeader className="break-all">{f.path}</TableRowHeader>
                      <TableCell numeric>{formatBytes(f.sizeBytes)}</TableCell>
                      <TableCell>{roster.nameOf(f.addedBy)}</TableCell>
                      <TableCell>
                        <DateTime value={f.addedAt} />
                      </TableCell>
                      <TableCell>
                        <RowActions>
                          <IconButton
                            icon={DownloadIcon}
                            label={`Download ${f.path}`}
                            disabled={mutation.pending}
                            onClick={() => void download(f)}
                          />
                          {canEdit && (
                            <IconButton
                              icon={Trash2Icon}
                              label={`Delete ${f.path}`}
                              variant="danger"
                              data-remove=""
                              disabled={mutation.pending}
                              onClick={(e) => void remove(f, index, eventTrigger(e))}
                            />
                          )}
                        </RowActions>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )
        }
      </ResourceView>
      <EntityPanel
        open={panel.open}
        onOpenChange={panel.onOpenChange}
        returnFocus={panel.returnFocus}
        title="Add files"
        description="The files are saved together as one version. A file whose name is taken is not replaced."
      >
        <form
          aria-label="Add files"
          onSubmit={(e) => void upload(e)}
          className="flex flex-col gap-3"
        >
          <Field label="Files">
            <TextInput ref={picker} type="file" multiple required className="py-0.5" />
          </Field>
          <Field label="Folder inside (optional)">
            <TextInput value={into} maxLength={200} onChange={(e) => setInto(e.target.value)} />
          </Field>
          {mutation.error && <ErrorNotice error={mutation.error} />}
          <div>
            <Button type="submit" variant="primary" loading={mutation.pending}>
              Add files
            </Button>
          </div>
        </form>
      </EntityPanel>
      {confirmDialog}
    </section>
  );
}
