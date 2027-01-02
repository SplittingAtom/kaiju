import { Hono, type Context } from "hono";
import { withTeam, type KaijuTx } from "@kaiju/db";
import {
  ATTACHED_FOLDERS_MAX,
  MARKED_FOLDERS_MAX,
  MEMBER_FOLDERS_MAX,
  attachToNewRequestSchema,
} from "@kaiju/protocol";
import type { TeamVariables } from "../authz/middleware.js";
import { notifyTeamWorkspaces } from "../event-stream/access.js";
import { invalidRequest, param, parseBody } from "../http/request.js";
import { delegationOf } from "../kaiju-mcp/delegation.js";
import { loadAccess } from "../projects/access.js";
import {
  attachToNewState,
  attachToProject,
  attachToThread,
  detachFromProject,
  detachFromThread,
  foldersOfProject,
  foldersOfThread,
  folderUsedIn,
  lockForMarking,
  lockMemberFolders,
  markFolder,
  toAttachedFolder,
  unmarkFolder,
  type AttachRefusal,
  type MarkRefusal,
} from "../projects/attached-folders.js";
import { folderMounts } from "../projects/member-folders.js";
import { toProject } from "../projects/repository.js";
import { lockForChange } from "../threads/mutations.js";
import { findThread, isLockTimeout, type Viewer } from "../threads/repository.js";
import { uuidSchema } from "../threads/schemas.js";
import { failure, type ProjectContext, type ProjectKit } from "./projects/shared.js";
import { fail, threadIdParam, type ThreadContext, type ThreadKit } from "./threads/shared.js";

/**
 * Shared folders attached to projects and conversations, the mark Attach to new conversations and
 * where a folder is used (KOBE-1208, Shared Folders section 6; contract
 * `packages/protocol/src/attached-folders.ts`). Every decision is `loadAccess` for projects and
 * folders, and ownership for conversations.
 */

const LIMITS = {
  project: [
    ATTACHED_FOLDERS_MAX,
    `A project can have at most ${ATTACHED_FOLDERS_MAX} shared folders attached. Detach one first.`,
  ],
  conversation: [
    ATTACHED_FOLDERS_MAX,
    `You can attach at most ${ATTACHED_FOLDERS_MAX} shared folders to a conversation. Detach one first.`,
  ],
  member: [
    MEMBER_FOLDERS_MAX,
    `You have attached ${MEMBER_FOLDERS_MAX} different shared folders to your conversations, the most a member can. Detach one you no longer need, or move a conversation that uses it to Trash, then try again.`,
  ],
} as const;

const REFUSALS = {
  folder_not_found: [404, "not_found", "No shared folder with that id is available to you."],
  not_a_folder: [422, "not_a_folder", "Only a shared folder can be attached."],
  folder_archived: [
    409,
    "folder_archived",
    "The folder is archived: it stays where it is attached but can't be attached anywhere new.",
  ],
  marked_folder_not_yours: [
    403,
    "marked_folder_not_yours",
    "Only an owner of that folder or a Workspace admin can replace it. Ask a Workspace admin.",
  ],
} as const;

/** "1.2 GiB", "300 MiB". */
const formatBytes = (n: number): string =>
  n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GiB` : `${Math.ceil(n / 1024 ** 2)} MiB`;

export function attachRefusal(c: Context, refused: AttachRefusal | MarkRefusal) {
  if (refused.error === "folder_limit") {
    const [limit, message] = LIMITS[refused.scope];
    return c.json({ code: refused.error, message, scope: refused.scope, limit }, 409);
  }
  if (refused.error === "marked_folder_limit") {
    return c.json(
      {
        code: refused.error,
        message: `At most ${MARKED_FOLDERS_MAX} shared folders can attach to new conversations. ${
          refused.folders.some((f) => f.can_replace)
            ? "Choose which one to replace."
            : "None of them is yours to replace. Ask a Workspace admin."
        }`,
        limit: MARKED_FOLDERS_MAX,
        folders: refused.folders,
      },
      409,
    );
  }
  if (refused.error === "marked_folder_size") {
    const marked = refused.folders.reduce((n, f) => n + f.size_bytes, 0);
    return c.json(
      {
        code: refused.error,
        message: `Shared folders that attach to new conversations can hold ${formatBytes(refused.limitBytes)} together, because every member's sandbox gets a copy. This one holds ${formatBytes(refused.sizeBytes)} and the others ${formatBytes(marked)}.`,
        limit_bytes: refused.limitBytes,
        size_bytes: refused.sizeBytes,
        marked_bytes: marked,
        folders: refused.folders,
      },
      409,
    );
  }
  const [status, code, message] = REFUSALS[refused.error];
  return c.json({ code, message }, status);
}

/**
 * SE4, AT6: only the member, in Kaiju. An agent may save only in attached folders, so one that could
 * attach or mark a folder through the member's delegated session would choose its own reach.
 */
export const memberOnly = (
  c: Context,
  message = "Only a member can change which conversations a shared folder is attached to.",
): Response | null =>
  delegationOf(c) === undefined
    ? null
    : c.json(
        {
          code: "member_session_required",
          message,
        },
        403,
      );

const folderParam = (c: Context) => param(c, "folder_id", uuidSchema);

export function projectFolderRoutes(kit: ProjectKit): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const { deps, db, viewerOf, withProject } = kit;

  const answer = async (c: Context, tx: KaijuTx, teamId: string, projectId: string) =>
    c.json({
      folders: (await foldersOfProject(tx, teamId, projectId)).map((f) => toAttachedFolder(f)),
      limit: ATTACHED_FOLDERS_MAX,
    });

  app.get("/:id/folders", (c) =>
    withProject(c, "view", (tx, a) => answer(c, tx, a.project.teamId, a.project.id)),
  );

  const change = async (c: ProjectContext, attach: boolean) => {
    const refusedAgent = memberOnly(c);
    if (refusedAgent) return refusedAgent;
    const folder = folderParam(c);
    if (!folder.success) return attachRefusal(c, { error: "folder_not_found" });
    let projectId: string | undefined;
    const res = await withProject(c, "edit", async (tx, { project }) => {
      // SF2: a folder has files only, so nothing is attached to one.
      if (project.kind === "folder") return failure(c, "not_for_folders");
      if (project.archivedAt !== null) return failure(c, "archived");
      if (attach) {
        const refused = await attachToProject(tx, viewerOf(c), project.id, folder.data);
        if (refused) return attachRefusal(c, refused);
      } else {
        await detachFromProject(tx, project.teamId, project.id, folder.data);
      }
      projectId = project.id;
      // Every open page that shows the project, not only members who have it in their files.
      await notifyTeamWorkspaces(tx, project.teamId);
      return answer(c, tx, project.teamId, project.id);
    });
    // Everyone with a conversation in the project gets or loses the folder, not only at their next run.
    if (projectId !== undefined) {
      const { teamId, userId } = viewerOf(c);
      await deps.projectMounts.projectChanged(teamId, projectId, userId);
    }
    return res;
  };
  app.put("/:id/folders/:folder_id", (c) => change(c, true));
  app.delete("/:id/folders/:folder_id", (c) => change(c, false));

  app.get("/:id/used-in", (c) =>
    withProject(c, "view", async (tx, { project }) =>
      project.kind === "folder"
        ? c.json(await folderUsedIn(tx, project))
        : attachRefusal(c, { error: "not_a_folder" }),
    ),
  );

  app.get("/:id/attach-to-new", (c) =>
    withProject(c, "view", async (tx, { project }) =>
      project.kind === "folder"
        ? c.json(await attachToNewState(tx, project, deps.projectMounts.markedFoldersMaxBytes))
        : attachRefusal(c, { error: "not_a_folder" }),
    ),
  );

  /** AT9: the folder's owners and Workspace admins, in person: never through an agent (SE4). */
  const mark = async (c: ProjectContext, on: boolean) => {
    const refusedAgent = memberOnly(c);
    if (refusedAgent) return refusedAgent;
    const id = param(c, "id", uuidSchema);
    if (!id.success) return failure(c, "not_found");
    const body = on ? await parseBody(c, attachToNewRequestSchema) : {};
    if (!body) return invalidRequest(c, "Give replace: the marked folder to replace, or nothing.");
    const viewer = viewerOf(c);
    return withTeam(db, viewer.teamId, async (tx) => {
      const replace = on ? body.replace : undefined;
      await lockForMarking(tx, viewer.teamId, [id.data, ...(replace ? [replace] : [])]);
      const access = await loadAccess(tx, viewer, id.data);
      if (!access) return failure(c, "not_found");
      if (!access.can.manage) return failure(c, "forbidden");
      if (on) {
        const refused = await markFolder(
          tx,
          viewer,
          access,
          replace,
          deps.projectMounts.markedFoldersMaxBytes,
        );
        if (refused) return attachRefusal(c, refused);
      } else {
        await unmarkFolder(tx, access);
      }
      // Open pages show which folders new conversations get.
      await notifyTeamWorkspaces(tx, viewer.teamId);
      const after = await loadAccess(tx, viewer, id.data);
      if (!after) return failure(c, "not_found");
      return c.json(await toProject(tx, viewer.teamId, after.project, after.role));
    });
  };
  app.put("/:id/attach-to-new", (c) => mark(c, true));
  app.delete("/:id/attach-to-new", (c) => mark(c, false));

  return app;
}

export function threadFolderAttachRoutes(kit: ThreadKit): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const { deps, asViewer } = kit;

  const answer = async (c: Context, tx: KaijuTx, viewer: Viewer, threadId: string) => {
    const mounts = await folderMounts(
      tx,
      viewer.teamId,
      viewer.userId,
      deps.projectMounts.markedFoldersMaxBytes,
    );
    const folders = await foldersOfThread(tx, viewer.teamId, threadId);
    return c.json({
      folders: folders.map((f) => toAttachedFolder(f, mounts)),
      limit: ATTACHED_FOLDERS_MAX,
    });
  };

  // Whoever reads the conversation: folder names are readable by the whole Workspace. What the
  // owner's sandbox holds is told to the owner alone.
  app.get("/:id/folders", async (c) => {
    const id = threadIdParam(c);
    if (!id) return invalidRequest(c);
    return asViewer(c, async (tx, viewer) => {
      const found = await findThread(tx, viewer, id);
      if (!found) return fail(c, "thread_not_found");
      if (found.access === "owner") return answer(c, tx, viewer, id);
      const folders = await foldersOfThread(tx, viewer.teamId, id);
      return c.json({
        folders: folders.map((f) => toAttachedFolder(f)),
        limit: ATTACHED_FOLDERS_MAX,
      });
    });
  });

  const write = async (c: ThreadContext, attach: boolean) => {
    const refusedAgent = memberOnly(c);
    if (refusedAgent) return refusedAgent;
    const folder = param(c, "folderId", uuidSchema);
    if (!folder.success) return attachRefusal(c, { error: "folder_not_found" });
    const id = threadIdParam(c);
    if (!id) return invalidRequest(c);
    let res: Response;
    try {
      res = await asViewer(c, async (tx, viewer) => {
        await lockMemberFolders(tx, viewer);
        const own = await lockForChange(tx, viewer, id);
        if (!own.ok) return fail(c, own.error);
        if (own.thread.deletedAt) return fail(c, "thread_in_trash");
        if (attach) {
          const refused = await attachToThread(tx, viewer, id, folder.data);
          if (refused) return attachRefusal(c, refused);
        } else {
          await detachFromThread(tx, viewer.teamId, id, folder.data);
        }
        return answer(c, tx, viewer, id);
      });
    } catch (err) {
      if (isLockTimeout(err)) return fail(c, "thread_busy");
      throw err;
    }
    if (res.ok) await deps.projectMounts.reconcileUser(c.get("team").id, c.get("user").id);
    return res;
  };
  app.put("/:id/folders/:folderId", (c) => write(c, true));
  app.delete("/:id/folders/:folderId", (c) => write(c, false));

  return app;
}
