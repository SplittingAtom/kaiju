"use client";

import { WORKSPACE_FOLDER_PLACEHOLDER, type FolderFileMark } from "@kaiju/protocol";
import { DownloadIcon, Trash2Icon } from "lucide-react";
import { useCallback, useRef, useState, type FormEvent } from "react";
import { formatBytes } from "../../lib/files/format";
import { saveBytes } from "../../lib/files/save";
import { cleanFolder, describeFolderError, wordedFolder } from "../../lib/folders/api";
import { MARK_LABELS, type FolderMarks } from "../../lib/folders/changes";
import type { Project, ProjectFile } from "../../lib/projects/api";
import type { ApiResult } from "../../lib/api/client";
import type { PendingUpload, SeenFile, UploadResult } from "../../lib/projects/direct-files";
import { wordedConflict } from "../../lib/projects/direct-files-api";
import { projectFolderPath } from "../../lib/projects/files-panel";
import { baseName } from "../../lib/files/tree";
import { ErrorNotice, PageMutationStatus } from "../admin/error-notice";
import { DateTime, ResourceView } from "../admin/parts";
import { useFocusAfterRemoval } from "../admin/use-focus-after-removal";
import { useReloadOn, useResource } from "../admin/use-resource";
import { DirectDelete, UploadTaken } from "../files/direct-dialogs";
import { useProjectMutation } from "../projects/use-project-mutation";
import { useCommitsApi, useDirectFiles, useProjectsApi, useRoster } from "../projects/use-projects";
import {
  Badge,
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
  useEntityPanel,
} from "../ui/console";

function ChangeMark({ mark }: { readonly mark: FolderFileMark | undefined }) {
  return mark && <Badge tone="accent">{MARK_LABELS[mark]}</Badge>;
}

/** The list's heading: focus lands here when a delete empties the list. */
const HEADING = "folder-files";

/** An empty folder is kept by a file that is not one to show (KOBE-1133). */
const isPlaceholder = (path: string) => baseName(path) === WORKSPACE_FOLDER_PLACEHOLDER;

/**
 * A shared folder's files (KOBE-1204): everyone in the workspace reads and downloads them; editors
 * add and delete, and each change is saved as a version at once.
 */
export function FolderFiles({
  folder,
  canEdit,
  marks,
  filesVersion,
  onRead,
}: {
  readonly folder: Project;
  /** Goes up when the History changed the files: they are read again. */
  readonly filesVersion: number;
  readonly canEdit: boolean;
  /** The member's New and Updated marks (KOBE-1207). */
  readonly marks: FolderMarks | undefined;
  /** The files are read again after a change: so are the marks. */
  onRead(): void;
}) {
  const projects = useProjectsApi();
  const commits = useCommitsApi();
  const direct = useDirectFiles();
  const { state, reload: readFiles } = useResource(async () => {
    const res = await projects.files(folder.id);
    return res.ok ? { ...res, data: res.data.filter((f) => !isPlaceholder(f.path)) } : res;
  });
  const reload = useCallback(() => {
    readFiles();
    onRead();
  }, [readFiles, onRead]);
  useReloadOn(filesVersion, reload);
  const roster = useRoster();
  const mutation = useProjectMutation();
  const picker = useRef<HTMLInputElement>(null);
  const [into, setInto] = useState("");
  /** Added files whose names are taken: nothing is saved until the member chooses. */
  const [taken, setTaken] = useState<PendingUpload | null>(null);
  const question = useRef<HTMLDivElement>(null);
  const [deleting, setDeleting] = useState<{
    readonly file: ProjectFile;
    readonly index: number;
    readonly trigger: HTMLElement | null;
  } | null>(null);
  const panel = useEntityPanel<never>();
  const focus = useFocusAfterRemoval(
    state.status === "ready" ? state.data.map((f) => f.id) : null,
    HEADING,
  );
  const add = canEdit ? { addLabel: "Add files", onAdd: openAdd } : {};

  function openAdd(opener: HTMLElement | null) {
    mutation.clear();
    setInto("");
    setTaken(null);
    panel.create(opener);
  }

  /** Saves the files, or asks what to do with the names that are taken. */
  async function saveFiles(work: () => Promise<UploadResult>) {
    let pending: PendingUpload | null = null;
    let saved: readonly string[] = [];
    const answered = await mutation.run(
      async (): Promise<ApiResult<unknown>> => {
        const res = await work();
        if (res.status === "error") {
          const message = describeFolderError(res.error);
          return {
            ok: false,
            error: {
              ...res.error,
              message:
                res.file === undefined ? message : `${res.file}: ${message} Nothing was saved.`,
            },
          };
        }
        if (res.status === "taken") ({ pending } = res);
        else saved = res.paths;
        return { ok: true, status: 200, data: undefined };
      },
      () =>
        saved.length === 0
          ? null
          : saved.length === 1
            ? `Added ${baseName(saved[0] ?? "")}.`
            : `Added ${saved.length} files.`,
    );
    if (!answered) return; // the form or the question stays, to try again
    setTaken(pending);
    panel.close();
    if (saved.length > 0) reload();
  }

  /** The question is answered: back to the + it came from, unless there is another one. */
  const toAdd = () =>
    setTimeout(() => {
      if (!question.current?.hasChildNodes()) panel.returnFocus()?.focus();
    });

  async function upload(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const files = [...(picker.current?.files ?? [])];
    if (files.length === 0) return;
    await saveFiles(() => direct.upload(folder.id, cleanFolder(into), files));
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
        saveBytes(baseName(file.path), bytes);
        return `Downloaded ${file.path}.`;
      },
    );
  }

  async function remove(file: ProjectFile, index: number, seen: readonly SeenFile[]) {
    const done = await mutation.run(
      async () => wordedFolder(wordedConflict(await direct.remove(folder.id, seen), "deleted")),
      () => `Deleted ${file.path}.`,
    );
    setDeleting(null);
    if (done) focus.removed(file.id, index);
    reload(); // a refused delete: someone changed the list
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
      <div ref={question}>
        {taken && (
          <UploadTaken
            pending={taken}
            busy={mutation.pending}
            onChoose={(how) => {
              void saveFiles(() => direct.finishUpload(folder.id, taken, how)).then(toAdd);
            }}
            onCancel={() => {
              setTaken(null);
              toAdd();
            }}
          />
        )}
      </div>
      {deleting && (
        <DirectDelete
          key={`${deleting.file.path}:${deleting.file.sha256}`}
          entry={{
            name: baseName(deleting.file.path),
            path: `${projectFolderPath(folder.slug)}/${deleting.file.path}`,
            type: "file",
            sizeBytes: deleting.file.sizeBytes,
            mtime: deleting.file.addedAt,
            source: "synced",
            area: "projects",
            sha256: deleting.file.sha256,
          }}
          target={{
            id: folder.id,
            slug: folder.slug,
            name: folder.name,
            path: deleting.file.path,
          }}
          files={direct}
          busy={mutation.pending}
          onConfirm={(seen) => void remove(deleting.file, deleting.index, seen)}
          onCancel={() => {
            setDeleting(null);
            deleting.trigger?.focus();
          }}
        />
      )}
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
                      <TableRowHeader className="break-all">
                        {f.path} <ChangeMark mark={marks?.get(f.path)} />
                      </TableRowHeader>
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
                              onClick={(e) => {
                                mutation.clear();
                                setDeleting({ file: f, index, trigger: eventTrigger(e) });
                              }}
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
        // The question of a taken name follows the closed panel.
        returnFocus={() => question.current?.querySelector("button") ?? panel.returnFocus()}
        title="Add files"
        description="The files are saved together as one version."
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
    </section>
  );
}
