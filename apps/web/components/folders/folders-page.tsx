"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { projectPermissions } from "@kaiju/protocol";
import { wordedFolder, type FolderInput } from "../../lib/folders/api";
import type { Project } from "../../lib/projects/api";
import { useTeamAccess } from "../admin/console-context";
import { ErrorNotice, PageMutationStatus } from "../admin/error-notice";
import { DateTime, ResourceView } from "../admin/parts";
import { useResource } from "../admin/use-resource";
import { useOpenOnNew } from "../projects/use-open-on-new";
import { useProjectMutation } from "../projects/use-project-mutation";
import {
  Checkbox,
  EntityPanel,
  ListEmpty,
  ListSection,
  PageHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  useEntityPanel,
} from "../ui/console";
import { EMPTY_FOLDER, FOLDER_AUDIENCE_HINT, FolderForm } from "./folder-form";
import { useFoldersApi } from "./use-folders";

/**
 * The Workspace's shared folders (KOBE-1204), list first like Projects: "Shared folders (N)" with a
 * + that opens New shared folder, also from the rail's + (`#new`).
 */
export function FoldersPage() {
  const access = useTeamAccess();
  const api = useFoldersApi();
  const [archived, setArchived] = useState(false);
  const mutation = useProjectMutation();
  const canCreate = projectPermissions(access.role, undefined).create;
  const panel = useEntityPanel<never>();
  const { state, reload } = useResource(() => api.list(archived));
  const ownerless = useOwnerless(access.role === "team_admin");
  // A fresh form each time the panel opens: a discarded draft doesn't come back.
  const [formKey, setFormKey] = useState(0);
  const add = canCreate ? { addLabel: "New shared folder", onAdd: openCreate } : {};

  useOpenOnNew(canCreate, () => openCreate(null));

  function openCreate(opener: HTMLElement | null) {
    mutation.clear();
    setFormKey((n) => n + 1);
    panel.create(opener);
  }

  async function create(input: FolderInput) {
    const done = await mutation.run(
      async () => wordedFolder(await api.create(input)),
      (f) => `Created ${f.name}.`,
    );
    if (done) {
      panel.close();
      reload();
    }
  }

  return (
    <>
      <PageHeader
        title="Shared folders"
        description="Files the whole workspace uses, in one place. Every change is saved as a version at once."
      />
      <PageMutationStatus error={mutation.error} notice={mutation.notice} panelOpen={panel.open} />
      <ListSection
        id="shared-folders-list"
        title="Shared folders"
        count={state.status === "ready" ? state.data.length : null}
        {...add}
        addRef={panel.addRef}
        actions={
          <Checkbox
            label="Show archived folders"
            checked={archived}
            onChange={(e) => {
              setArchived(e.target.checked);
              reload();
            }}
          />
        }
      >
        <ResourceView state={state} label="shared folders">
          {(folders) =>
            folders.length === 0 ? (
              <ListEmpty title="No shared folders yet." {...add}>
                {canCreate ? "Create one to keep files everyone in the workspace uses." : null}
              </ListEmpty>
            ) : (
              <FolderTable folders={folders} ownerless={ownerless} />
            )
          }
        </ResourceView>
      </ListSection>
      <EntityPanel
        open={panel.open}
        onOpenChange={panel.onOpenChange}
        returnFocus={panel.returnFocus}
        title="New shared folder"
        description={FOLDER_AUDIENCE_HINT}
      >
        <FolderForm
          key={formKey}
          initial={EMPTY_FOLDER}
          submitLabel="Create shared folder"
          withAccess
          pending={mutation.pending}
          onSubmit={(input) => void create(input)}
        />
        {mutation.error && <ErrorNotice error={mutation.error} />}
      </EntityPanel>
    </>
  );
}

function FolderTable({
  folders,
  ownerless,
}: {
  readonly folders: readonly Project[];
  /** Workspace admins see the folders whose owner left (SF10, "No owner: assign one"). */
  readonly ownerless: ReadonlySet<string>;
}) {
  return (
    <Table caption="Shared folders in this workspace" hideCaption>
      <TableHead>
        <TableRow>
          <TableHeader>Folder</TableHeader>
          <TableHeader>Your role</TableHeader>
          <TableHeader numeric>Files</TableHeader>
          <TableHeader>Updated</TableHeader>
        </TableRow>
      </TableHead>
      <TableBody>
        {folders.map((f) => (
          <TableRow key={f.id}>
            <TableRowHeader>
              <Link href={`/me/folders/${f.id}`}>{f.name}</Link>
              {f.archivedAt !== null && " (archived)"}
              {ownerless.has(f.id) && (
                <div className="text-sm font-normal">
                  <Link href={`/me/folders/${f.id}#people`}>No owner: assign one</Link>
                </div>
              )}
              {f.description && (
                <div className="text-sm font-normal text-console-muted">{f.description}</div>
              )}
            </TableRowHeader>
            <TableCell>{f.myRole ?? "Team admin"}</TableCell>
            <TableCell numeric>{f.fileCount}</TableCell>
            <TableCell>
              <DateTime value={f.updatedAt} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** Ids of the folders without an owner (team admins only; nothing when it cannot be read). */
function useOwnerless(teamAdmin: boolean): ReadonlySet<string> {
  const api = useFoldersApi();
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!teamAdmin) return;
    let current = true;
    void api.noOwner().then((res) => {
      if (current && res.ok) setIds(new Set(res.data.map((f) => f.id)));
    });
    return () => {
      current = false;
    };
  }, [api, teamAdmin]);
  return ids;
}
