"use client";

/**
 * Archive, unarchive and delete a shared folder (KOBE-1210, SF7, SF8), for its owners and Workspace
 * admins. Loaded with the folder's Settings tab.
 */
import { WORKSPACE_FOLDER_PLACEHOLDER } from "@kaiju/protocol";
import type { ReactNode } from "react";
import type { ApiResult } from "../../lib/api/client";
import { baseName } from "../../lib/files/tree";
import { changedUseOf, wordedFolder, type FolderUsedIn } from "../../lib/folders/api";
import type { Project } from "../../lib/projects/api";
import { visible } from "../../lib/security/visible";
import { MutationStatus } from "../admin/error-notice";
import { useResource } from "../admin/use-resource";
import { useProjectMutation } from "../projects/use-project-mutation";
import { useProjectsApi } from "../projects/use-projects";
import { useNavigate } from "../shell/use-navigate";
import { Button, Section, eventTrigger, useConfirm } from "../ui/console";
import { useFoldersApi } from "./use-folders";

/** What the dialog lists: the projects by name, and that conversations are not counted (UI5). */
function Affected({
  used,
  changed,
  marked,
  children,
}: {
  readonly used: FolderUsedIn;
  /** The server found another list than the one confirmed. */
  readonly changed: boolean;
  /** What happens to the mark for new conversations, when the folder has it. */
  readonly marked: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 [&>p]:m-0">
      {changed && (
        <p>
          <strong>Where it is used has changed. Nothing was done yet: please check again.</strong>
        </p>
      )}
      <p>{children}</p>
      {used.projects.length === 0 ? (
        <p>It is not attached to any project.</p>
      ) : (
        <>
          <p>It is attached to:</p>
          <ul aria-label="Projects using this folder" className="m-0 ps-5">
            {used.projects.map((p) => (
              <li key={p.id} className="break-words">
                {visible(p.name)}
                {p.archivedAt !== null && " (archived)"}
              </li>
            ))}
          </ul>
        </>
      )}
      {used.attachToNew && <p>{marked}</p>}
      <p>Conversations can have it too. They are private, so they are not counted here.</p>
    </div>
  );
}

export function FolderLifecycle({
  folder,
  onChanged,
}: {
  readonly folder: Project;
  readonly onChanged: () => void;
}) {
  const api = useFoldersApi();
  const projects = useProjectsApi();
  const files = useResource(() => projects.files(folder.id));
  const mutation = useProjectMutation();
  const navigate = useNavigate();
  const [confirm, confirmDialog] = useConfirm();
  const archived = folder.archivedAt !== null;
  const name = visible(folder.name);

  /**
   * Reads where the folder is used, asks, and acts on exactly that. When the server finds it used
   * elsewhere by then, it refuses with the new list, and the question is asked again.
   */
  async function askAndRun(
    ask: (used: FolderUsedIn, changed: boolean) => Promise<boolean>,
    act: (seen: FolderUsedIn) => Promise<ApiResult<unknown>>,
    notice: string,
  ): Promise<boolean> {
    let used: FolderUsedIn | undefined;
    await mutation.run(async () => {
      const res = await api.usedIn(folder.id);
      if (res.ok) used = res.data;
      return wordedFolder(res);
    });
    for (let changed = false; used !== undefined; changed = true) {
      const seen: FolderUsedIn = used;
      if (!(await ask(seen, changed))) return false;
      used = undefined;
      const done = await mutation.run(
        async () => {
          const res = await act(seen);
          if (!res.ok) used = changedUseOf(res.error);
          return wordedFolder(res);
        },
        () => notice,
      );
      if (done) return true;
      if (used !== undefined) mutation.clear();
    }
    return false;
  }

  async function archive(trigger: HTMLElement | null) {
    const done = await askAndRun(
      (used, changed) =>
        confirm(
          {
            title: `Archive ${name}?`,
            description: (
              <Affected
                used={used}
                changed={changed}
                marked="New conversations get this folder now. That stops, and unarchiving doesn't bring it back."
              >
                Nobody can edit it or attach it anywhere new. Where it is attached, people and
                agents can still read it, labelled as archived.
              </Affected>
            ),
            confirmLabel: "Archive folder",
          },
          trigger,
        ),
      (seen) => api.archive(folder.id, seen),
      "Archived.",
    );
    if (done) onChanged();
  }

  async function unarchive(trigger: HTMLElement | null) {
    const yes = await confirm(
      {
        title: `Unarchive ${name}?`,
        description:
          "People can edit it and attach it again. Where agents could save to it without asking, they can again. New conversations don't get it by themselves, also if they did before: turn that on again if you want it.",
        confirmLabel: "Unarchive folder",
        tone: "primary",
      },
      trigger,
    );
    if (!yes) return;
    const done = await mutation.run(
      async () => wordedFolder(await api.unarchive(folder.id)),
      () => "Unarchived.",
    );
    if (done) onChanged();
  }

  async function remove(trigger: HTMLElement | null) {
    const done = await askAndRun(
      (used, changed) =>
        confirm(
          {
            title: `Delete ${name} for good?`,
            description: (
              <Affected
                used={used}
                changed={changed}
                marked="New conversations get this folder now. That stops."
              >
                It disappears everywhere it is attached, and its history is deleted too.
                {!archived && " Archive it instead to keep its history."}
              </Affected>
            ),
            confirmLabel: "Delete folder",
          },
          trigger,
        ),
      (seen) => api.remove(folder.id, seen),
      "Deleted.",
    );
    if (done) navigate("/me/folders");
    else files.reload(); // somebody may have added a file
  }

  return (
    <Section
      title={archived ? "Unarchive or delete" : "Archive or delete"}
      description={
        archived
          ? "While it is archived, nobody can edit this folder or attach it anywhere new."
          : "An archived folder stays readable where it is attached, and nobody can edit it."
      }
    >
      <MutationStatus error={mutation.error} notice={mutation.notice} />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          loading={mutation.pending}
          onClick={(e) => void (archived ? unarchive : archive)(eventTrigger(e))}
        >
          {archived ? "Unarchive…" : "Archive…"}
        </Button>
        {files.state.status === "ready" && files.state.data.length === 0 && (
          <Button
            variant="danger"
            disabled={mutation.pending}
            onClick={(e) => void remove(eventTrigger(e))}
          >
            Delete…
          </Button>
        )}
      </div>
      {files.state.status === "ready" && files.state.data.length > 0 && (
        <p className="m-0 mt-2 text-sm text-console-muted">
          {whyNotDeleted(
            files.state.data.filter((f) => baseName(f.path) !== WORKSPACE_FOLDER_PLACEHOLDER)
              .length,
            archived,
          )}
        </p>
      )}
      {confirmDialog}
    </Section>
  );
}

/** SF8. An empty folder inside is a file the pages don't show; the rail can delete it. */
function whyNotDeleted(files: number, archived: boolean): string {
  const holds =
    files === 0
      ? "This one still has empty folders inside: delete them in the Shared Folders section"
      : `This one has ${files === 1 ? "1 file" : `${files} files`}: delete ${files === 1 ? "it" : "them"}`;
  return `Only an empty folder can be deleted. ${holds} first${archived ? ", after unarchiving it" : ""}.`;
}
