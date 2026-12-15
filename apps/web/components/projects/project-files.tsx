"use client";

import { Trash2Icon } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { worded, type Project, type ProjectFile } from "../../lib/projects/api";
import { ErrorNotice, PageMutationStatus } from "../admin/error-notice";
import { DateTime, ResourceView } from "../admin/parts";
import { useFocusAfterRemoval } from "../admin/use-focus-after-removal";
import { useMutation, useResource } from "../admin/use-resource";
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

import { useProjectsApi, useRoster } from "./use-projects";

/** The list's heading: focus lands here when a delete empties the list. */
const HEADING = "project-files";

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/**
 * Files of one project at its latest commit: everyone who can see the project reads them (mounted
 * read-only in their files while a conversation of theirs is in it); editors and owners change them.
 */
export function ProjectFiles({
  project,
  canManage,
}: {
  readonly project: Project;
  readonly canManage: boolean;
}) {
  const api = useProjectsApi();
  const { state, reload } = useResource(() => api.files(project.id));
  const roster = useRoster();
  const mutation = useMutation();
  const editable = canManage && project.archivedAt === null;
  const picker = useRef<HTMLInputElement>(null);
  const [folder, setFolder] = useState("");
  const [confirm, confirmDialog] = useConfirm();
  const focus = useFocusAfterRemoval(
    state.status === "ready" ? state.data.map((f) => f.id) : null,
    HEADING,
  );

  const panel = useEntityPanel<never>();

  function openAdd(opener: HTMLElement | null) {
    mutation.clear();
    setFolder("");
    panel.create(opener);
  }

  async function upload(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const file = picker.current?.files?.[0];
    if (!file) return;
    const done = await mutation.run(
      async () => worded(await api.uploadFile(project.id, file, folder.trim())),
      () => `Added ${file.name}.`,
    );
    if (done) {
      panel.close();
      reload();
    }
  }

  async function remove(file: ProjectFile, index: number, trigger: HTMLElement | null) {
    const yes = await confirm(
      {
        title: `Delete ${file.path} from this project?`,
        description: "Members lose it at their next sync.",
        confirmLabel: "Delete file",
      },
      trigger,
    );
    if (!yes) return;
    const done = await mutation.run(
      async () => worded(await api.removeFile(project.id, file.id)),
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
        {...(editable ? { addLabel: "Add a file", onAdd: openAdd } : {})}
        addRef={panel.addRef}
        description={`The project's files at its latest commit. They appear read-only in your files under projects/${project.slug} while a conversation of yours is in the project; editors check the project out to change them and commit. Files an agent proposed and a person approved are marked below.`}
      />
      <PageMutationStatus error={mutation.error} notice={mutation.notice} panelOpen={panel.open} />
      <ResourceView state={state} label="files">
        {(files) =>
          files.length === 0 ? (
            <ListEmpty
              title="No files yet."
              {...(editable ? { addLabel: "Add a file", onAdd: openAdd } : {})}
            />
          ) : (
            <div ref={focus.container}>
              <Table caption="Project files" hideCaption>
                <TableHead>
                  <TableRow>
                    <TableHeader>File</TableHeader>
                    <TableHeader numeric>Size</TableHeader>
                    <TableHeader>Added by</TableHeader>
                    <TableHeader>Added</TableHeader>
                    {editable && (
                      <TableHeader>
                        <span className="sr-only">Actions</span>
                      </TableHeader>
                    )}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {files.map((f, index) => (
                    <TableRow key={f.id}>
                      <TableRowHeader className="break-all">
                        {f.path}
                        {f.source === "proposal" && (
                          <div className="text-sm font-normal text-console-muted">
                            Proposed by an agent, approved
                          </div>
                        )}
                        {f.pathTooLong && (
                          <div className="text-sm font-normal text-console-danger">
                            Path too long to appear in members' files: delete it and add it again
                            with a shorter folder or name.
                          </div>
                        )}
                      </TableRowHeader>
                      <TableCell numeric>{size(f.sizeBytes)}</TableCell>
                      <TableCell>{roster.nameOf(f.addedBy)}</TableCell>
                      <TableCell>
                        <DateTime value={f.addedAt} />
                      </TableCell>
                      {editable && (
                        <TableCell>
                          <RowActions>
                            <IconButton
                              icon={Trash2Icon}
                              label={`Delete ${f.path}`}
                              variant="danger"
                              data-remove=""
                              disabled={mutation.pending}
                              onClick={(e) => void remove(f, index, eventTrigger(e))}
                            />
                          </RowActions>
                        </TableCell>
                      )}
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
        title="Add a file"
        description="The upload is committed to the project; members get it at their next sync."
      >
        <form
          aria-label="Add a file"
          onSubmit={(e) => void upload(e)}
          className="flex flex-col gap-3"
        >
          <Field label="File">
            <TextInput ref={picker} type="file" required className="py-0.5" />
          </Field>
          <Field label="Folder (optional)">
            <TextInput value={folder} maxLength={200} onChange={(e) => setFolder(e.target.value)} />
          </Field>
          {mutation.error && <ErrorNotice error={mutation.error} />}
          <div>
            <Button type="submit" variant="primary" loading={mutation.pending}>
              Upload file
            </Button>
          </div>
        </form>
      </EntityPanel>
      {confirmDialog}
    </section>
  );
}
