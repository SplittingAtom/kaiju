"use client";

import Link from "next/link";
import { UnlinkIcon } from "lucide-react";
import { useMemo, useState } from "react";
import type { ApiResult } from "../../lib/api/client";
import { createAttachedApi, type AttachedFolder } from "../../lib/folders/attached-api";
import type { Project } from "../../lib/projects/api";
import { visible } from "../../lib/security/visible";
import { useTeamAccess } from "../admin/console-context";
import { ErrorNotice, PageMutationStatus } from "../admin/error-notice";
import { ResourceView } from "../admin/parts";
import { useFocusAfterRemoval } from "../admin/use-focus-after-removal";
import { useResource } from "../admin/use-resource";
import { useFoldersMoved } from "../folders/use-folder-events";
import { useFoldersApi } from "../folders/use-folders";
import {
  Button,
  EntityPanel,
  Field,
  IconButton,
  ListEmpty,
  ListHeading,
  RowActions,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  eventTrigger,
  useConfirm,
  useEntityPanel,
} from "../ui/console";
import { useProjectMutation } from "./use-project-mutation";

/** The section's heading: focus lands here when the last folder is detached. */
const HEADING = "project-shared-folders";

/**
 * The shared folders attached to a project (KOBE-1209, AT1): every conversation in it reads them.
 * Its editors attach and detach; everyone else sees the list.
 */
export function ProjectFolders({
  project,
  canEdit,
}: {
  readonly project: Project;
  readonly canEdit: boolean;
}) {
  const teamId = useTeamAccess().team.id;
  const api = useMemo(() => createAttachedApi(teamId), [teamId]);
  const place = { kind: "project", id: project.id } as const;
  const { state, reload } = useResource(() => api.list(place));
  useFoldersMoved(teamId, reload);
  const mutation = useProjectMutation();
  const [confirm, confirmDialog] = useConfirm();
  const panel = useEntityPanel<never>();
  const editable = canEdit && project.archivedAt === null;
  const ready = state.status === "ready" ? state.data : null;
  const full = ready !== null && ready.folders.length >= ready.limit;
  const ids = useMemo(() => ready?.folders.map((f) => f.id) ?? null, [ready]);
  const focus = useFocusAfterRemoval(ids, HEADING);

  const act = async <T,>(change: () => Promise<ApiResult<T>>, notice: string) => {
    const done = await mutation.run(change, () => notice);
    if (done) reload();
    return done;
  };

  async function detach(folder: AttachedFolder, index: number, trigger: HTMLElement | null) {
    const yes = await confirm(
      {
        title: `Detach ${visible(folder.name)} from this project?`,
        description:
          "Conversations in the project can no longer read it, unless they have it themselves. The folder and its files stay.",
        confirmLabel: "Detach",
      },
      trigger,
    );
    if (!yes) return;
    const done = await act(() => api.detach(place, folder.id), `Detached ${visible(folder.name)}.`);
    if (done) focus.removed(folder.id, index);
  }

  const adding =
    editable && !full
      ? {
          addLabel: "Attach a folder",
          onAdd: (opener: HTMLElement | null) => {
            mutation.clear();
            panel.create(opener);
          },
        }
      : {};

  return (
    <section aria-labelledby={HEADING} className="mt-6">
      <ListHeading
        id={HEADING}
        title="Shared folders"
        count={ready ? ready.folders.length : null}
        {...adding}
        addRef={panel.addRef}
        description={
          editable && full
            ? `Every conversation in this project can read these folders. A project can have ${ready.limit}: detach one to attach another.`
            : "Every conversation in this project can read these folders."
        }
      />
      <PageMutationStatus error={mutation.error} notice={mutation.notice} panelOpen={panel.open} />
      <ResourceView state={state} label="the shared folders">
        {(data) =>
          data.folders.length === 0 ? (
            <ListEmpty title="No shared folders attached." {...adding} />
          ) : (
            <div ref={focus.container}>
              <Table caption="Shared folders of this project" hideCaption>
                <TableHead>
                  <TableRow>
                    <TableHeader>Folder</TableHeader>
                    <TableHeader>Description</TableHeader>
                    {editable && (
                      <TableHeader>
                        <span className="sr-only">Actions</span>
                      </TableHeader>
                    )}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {data.folders.map((f, index) => (
                    <TableRow key={f.id}>
                      <TableRowHeader>
                        <Link href={`/me/folders/${f.id}`}>{visible(f.name)}</Link>
                        {f.archivedAt !== null && " (archived)"}
                      </TableRowHeader>
                      <TableCell>{f.description}</TableCell>
                      {editable && (
                        <TableCell>
                          <RowActions>
                            <IconButton
                              icon={UnlinkIcon}
                              label={`Detach ${visible(f.name)}`}
                              data-remove=""
                              disabled={mutation.pending}
                              onClick={(e) => void detach(f, index, eventTrigger(e))}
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
        title="Attach a shared folder"
        description="Every conversation in this project can read its files."
      >
        {panel.open && (
          <AttachForm
            attached={ids ?? []}
            pending={mutation.pending}
            onAttach={async (folder) => {
              const done = await act(
                () => api.attach(place, folder.id),
                `Attached ${visible(folder.name)}.`,
              );
              if (done) panel.close();
            }}
          />
        )}
        {mutation.error && <ErrorNotice error={mutation.error} />}
      </EntityPanel>
      {confirmDialog}
    </section>
  );
}

function AttachForm({
  attached,
  pending,
  onAttach,
}: {
  readonly attached: readonly string[];
  readonly pending: boolean;
  readonly onAttach: (folder: Project) => Promise<void>;
}) {
  const api = useFoldersApi();
  const { state } = useResource(() => api.list(false));
  const [id, setId] = useState("");
  return (
    <ResourceView state={state} label="the shared folders">
      {(all) => {
        const folders = all
          .filter((f) => !attached.includes(f.id))
          .sort((a, b) => a.name.localeCompare(b.name));
        const chosen = folders.find((f) => f.id === id);
        if (folders.length === 0) {
          return (
            <p className="m-0">
              {all.length === 0
                ? "This workspace has no shared folders yet."
                : "Every shared folder is attached already."}
            </p>
          );
        }
        return (
          <form
            aria-label="Attach a shared folder"
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (chosen) void onAttach(chosen);
            }}
          >
            <Field label="Shared folder" required>
              <Select value={chosen ? id : ""} onChange={(e) => setId(e.target.value)}>
                <option value="">Choose a folder…</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {visible(f.name)}
                  </option>
                ))}
              </Select>
            </Field>
            <div>
              <Button type="submit" variant="primary" loading={pending} disabled={!chosen}>
                Attach
              </Button>
            </div>
          </form>
        );
      }}
    </ResourceView>
  );
}
