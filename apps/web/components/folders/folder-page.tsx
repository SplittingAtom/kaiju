"use client";

import Link from "next/link";
import { lazy, Suspense, useCallback, useEffect, useReducer, useState } from "react";
import { projectPermissions, type ProjectEditAccess } from "@kaiju/protocol";
import { saveBytes } from "../../lib/files/save";
import { wordedFolder, type FolderInput } from "../../lib/folders/api";
import type { FolderMarks } from "../../lib/folders/changes";
import type { Project } from "../../lib/projects/api";
import { useTeamAccess } from "../admin/console-context";
import { MutationStatus } from "../admin/error-notice";
import { ResourceView } from "../admin/parts";
import { useResource } from "../admin/use-resource";
import { ProjectHistory } from "../projects/project-history";
import { ProjectMembers } from "../projects/project-members";
import { ProjectStorage } from "../projects/project-storage";
import { changedIn } from "../projects/project-form";
import { useProjectMutation } from "../projects/use-project-mutation";
import { useProjectsApi } from "../projects/use-projects";
import {
  Button,
  Notice,
  PageHeader,
  Section,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../ui/console";
import { EditAccessField, FolderForm } from "./folder-form";
import { FolderFiles } from "./folder-files";
import { FolderUsedIn } from "./folder-used-in";
import { useFoldersApi } from "./use-folders";

const AttachToNew = lazy(() => import("./attach-to-new").then((m) => ({ default: m.AttachToNew })));

const FolderLifecycle = lazy(() =>
  import("./folder-lifecycle").then((m) => ({ default: m.FolderLifecycle })),
);

const TABS = [
  ["files", "Files"],
  ["history", "History"],
  ["people", "People"],
  ["used-in", "Used in"],
  ["settings", "Settings"],
] as const;

/**
 * One shared folder (KOBE-1204, UI5): Files, History, People, Used in and Settings; `#history` and
 * the like open that tab. It never lists conversations: they are private to their owners.
 */
export function FolderPage({ folderId }: { readonly folderId: string }) {
  const api = useProjectsApi();
  const { state, reload } = useResource(() => api.get(folderId));
  return (
    <ResourceView state={state} label="the shared folder">
      {(folder) => <FolderView folder={folder} onChanged={reload} />}
    </ResourceView>
  );
}

export function FolderView({
  folder,
  onChanged,
}: {
  readonly folder: Project;
  readonly onChanged: () => void;
}) {
  const access = useTeamAccess();
  const api = useFoldersApi();
  const projects = useProjectsApi();
  const mutation = useProjectMutation();
  const editAccess = folder.editAccess ?? "contributors";
  const can = projectPermissions(access.role, folder.myRole ?? undefined, {
    kind: "folder",
    edit_access: editAccess,
  });
  const { name, description } = folder.toEdit ?? folder;
  const initial: FolderInput = { name, description, editAccess };
  const archived = folder.archivedAt !== null;
  const canManage = can.manage && !archived;
  const [tab, setTab] = useState("files");
  // The History may be gone when its change is through: the tab that shows now reads again.
  const [filesVersion, filesChanged] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const asked = window.location.hash.slice(1);
    if (TABS.some(([id]) => id === asked)) setTab(asked);
  }, []);

  // KOBE-1207: the page is open, whichever tab shows. Without an answer nothing is marked.
  const [marks, setMarks] = useState<FolderMarks>();
  const readMarks = useCallback(() => {
    void api.opened(folder.id).then((res) => {
      if (res.ok) setMarks(res.data);
    });
  }, [api, folder.id]);
  useEffect(readMarks, [readMarks]);

  async function save(input: Partial<FolderInput>, notice: string) {
    const done = await mutation.run(
      async () => wordedFolder(await api.update(folder.id, input)),
      () => notice,
    );
    if (done) onChanged();
  }

  async function downloadZip() {
    await mutation.run(
      () => projects.downloadHead(folder.id),
      (bytes) => {
        saveBytes(`${folder.slug}.zip`, bytes);
        return `Downloaded ${folder.slug}.zip.`;
      },
    );
  }

  return (
    <>
      <PageHeader
        back={<Link href="/me/folders">All shared folders</Link>}
        title={
          <>
            {folder.name}
            {archived && " (archived)"}
          </>
        }
        {...(folder.description ? { description: folder.description } : {})}
        actions={
          <Button disabled={mutation.pending} onClick={() => void downloadZip()}>
            Download as zip
          </Button>
        }
      />
      {archived ? (
        <Notice tone="warn" role="note">
          <p>This folder is archived and read-only. Its files and history stay readable.</p>
        </Notice>
      ) : (
        !can.edit && (
          <p className="m-0 mb-2 text-sm">
            You can read this folder, not change it.{" "}
            {editAccess === "chosen"
              ? "Its owners choose who can edit."
              : "Workspace admins and contributors can edit it."}
          </p>
        )
      )}
      <MutationStatus error={mutation.error} notice={mutation.notice} />
      <Tabs value={tab} onValueChange={setTab} className="mt-2">
        <TabsList label="Shared folder">
          {TABS.map(([id, label]) => (
            <TabsTrigger key={id} value={id}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="files">
          <FolderFiles
            folder={folder}
            canEdit={can.edit && !archived}
            marks={marks}
            filesVersion={filesVersion}
            onRead={readMarks}
          />
        </TabsContent>
        <TabsContent value="history">
          <ProjectHistory
            project={folder}
            canRevert={can.revert}
            canRestoreFile={can.edit}
            filesVersion={filesVersion}
            onFilesChanged={filesChanged}
          />
        </TabsContent>
        <TabsContent value="people">
          <Section title="Editing">
            <div className="max-w-md">
              <EditAccessField
                value={editAccess}
                disabled={!canManage || mutation.pending}
                onChange={(value: ProjectEditAccess) => void save({ editAccess: value }, "Saved.")}
              />
            </div>
          </Section>
          <ProjectMembers project={folder} canManage={can.manage_members} />
        </TabsContent>
        <TabsContent value="used-in">
          <FolderUsedIn folder={folder} />
        </TabsContent>
        <TabsContent value="settings">
          <Section title="Settings">
            {!can.manage && (
              <p className="m-0 text-sm text-console-muted">
                Only the folder&apos;s owners and workspace admins can change these.
              </p>
            )}
            <div className="max-w-xl">
              <FolderForm
                key={folder.updatedAt}
                initial={initial}
                submitLabel="Save changes"
                disabled={!canManage}
                pending={mutation.pending}
                onSubmit={(input) => void save(changedIn(initial, input), "Saved.")}
              />
            </div>
          </Section>
          {!archived && (
            <Suspense fallback={<p role="status">Loading…</p>}>
              <AttachToNew folder={folder} canManage={canManage} onChanged={onChanged} />
            </Suspense>
          )}
          <ProjectStorage project={folder} />
          {can.manage && (
            <Suspense fallback={<p role="status">Loading…</p>}>
              <FolderLifecycle folder={folder} onChanged={onChanged} />
            </Suspense>
          )}
        </TabsContent>
      </Tabs>
    </>
  );
}
