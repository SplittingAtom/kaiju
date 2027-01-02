import { createHash } from "node:crypto";
import {
  and,
  eq,
  inArray,
  isNull,
  ne,
  projectAttachedFolders,
  projects,
  sql,
  threadAttachedFolders,
  threads,
  type KaijuTx,
} from "@kaiju/db";
import {
  ATTACHED_FOLDERS_MAX,
  MARKED_FOLDERS_MAX,
  MEMBER_FOLDERS_MAX,
  type AttachedFolder,
  type AttachedFolderSource,
  type AttachToNewState,
  type FolderUsedInResponse,
} from "@kaiju/protocol";
import { recordAudit } from "../audit/record.js";
import { lockMarkedSizes } from "./marked-size.js";
import { loadAccess, type ProjectAccess, type ProjectRow } from "./access.js";
import { folderSizes, type FolderMounts } from "./member-folders.js";

/**
 * Shared folders attached to projects and conversations, and the mark Attach to new conversations
 * (KOBE-1208, Shared Folders AT1, AT2, AT4, AT9, SF7). The one place that writes the attachment
 * tables and `projects.attach_to_new`, except that archiving ends the mark (`updateProject`).
 *
 * Each limit holds under concurrent requests because its count runs under a lock every writer of
 * that count takes: the project row (10 per project), the thread row (10 per conversation), an
 * advisory lock per member (20) and one per Workspace (5 marked). Lock order: advisory, thread or
 * project, then folder rows, several in id order. Attaching locks the folder so that it cannot be archived between
 * the check and the insert.
 */
interface Viewer {
  readonly teamId: string;
  readonly userId: string;
}

export type AttachRefusal =
  | { readonly error: "folder_not_found" | "not_a_folder" | "folder_archived" }
  | { readonly error: "folder_limit"; readonly scope: "project" | "conversation" | "member" };
export interface MarkedFolder {
  readonly id: string;
  readonly name: string;
  readonly size_bytes: number;
}
export type MarkRefusal =
  | { readonly error: "not_a_folder" | "folder_archived" | "marked_folder_not_yours" }
  | {
      readonly error: "marked_folder_limit";
      readonly folders: readonly (MarkedFolder & { readonly can_replace: boolean })[];
    }
  | {
      readonly error: "marked_folder_size";
      readonly limitBytes: number;
      readonly sizeBytes: number;
      readonly folders: readonly MarkedFolder[];
    };

const lockKey = (tx: KaijuTx, key: string) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);

/**
 * Why `folderId` can't be attached anywhere new; undefined when it can. The share lock keeps it from
 * being archived or deleted until this commits; members attaching the same folders, or starting
 * conversations that get them as marked, never wait for each other.
 */
async function folderRefusal(
  tx: KaijuTx,
  viewer: Viewer,
  folderId: string,
): Promise<AttachRefusal | undefined> {
  await tx
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.teamId, viewer.teamId), eq(projects.id, folderId)))
    .for("share");
  const access = await loadAccess(tx, viewer, folderId);
  if (!access) return { error: "folder_not_found" };
  if (access.project.kind !== "folder") return { error: "not_a_folder" };
  return access.project.archivedAt === null ? undefined : { error: "folder_archived" };
}

// ----------------------------------------------------------------------------- projects (AT1)

/** The caller holds the project row lock and checked `edit` and that it is not archived. */
export async function attachToProject(
  tx: KaijuTx,
  viewer: Viewer,
  projectId: string,
  folderId: string,
): Promise<AttachRefusal | undefined> {
  const there = and(
    eq(projectAttachedFolders.teamId, viewer.teamId),
    eq(projectAttachedFolders.projectId, projectId),
  );
  const rows = await tx
    .select({ id: projectAttachedFolders.folderId })
    .from(projectAttachedFolders)
    .where(there);
  if (rows.some((r) => r.id === folderId)) return undefined;
  const refused = await folderRefusal(tx, viewer, folderId);
  if (refused) return refused;
  if (rows.length >= ATTACHED_FOLDERS_MAX) return { error: "folder_limit", scope: "project" };
  await tx
    .insert(projectAttachedFolders)
    .values({ teamId: viewer.teamId, projectId, folderId, attachedBy: viewer.userId });
  await recordAudit(tx, {
    action: "project.folder_attached",
    teamId: viewer.teamId,
    target: { projectId, folderId },
  });
  return undefined;
}

export async function detachFromProject(
  tx: KaijuTx,
  teamId: string,
  projectId: string,
  folderId: string,
): Promise<void> {
  const gone = await tx
    .delete(projectAttachedFolders)
    .where(
      and(
        eq(projectAttachedFolders.teamId, teamId),
        eq(projectAttachedFolders.projectId, projectId),
        eq(projectAttachedFolders.folderId, folderId),
      ),
    )
    .returning({ id: projectAttachedFolders.folderId });
  if (gone.length === 0) return;
  await recordAudit(tx, {
    action: "project.folder_detached",
    teamId,
    target: { projectId, folderId },
  });
}

// ----------------------------------------------------------------------------- conversations (AT2)

/**
 * AT4: a member attaches at most 20 different folders across their conversations. Only their own
 * choices count: folders other people marked or attached to a project never use up their number.
 * Asked under {@link lockMemberFolders}, which is held until the attachments commit.
 */
async function memberLimitRefusal(
  tx: KaijuTx,
  viewer: Viewer,
  folderIds: readonly string[],
): Promise<AttachRefusal | undefined> {
  const rows = await tx
    .selectDistinct({ id: threadAttachedFolders.folderId })
    .from(threadAttachedFolders)
    .innerJoin(
      threads,
      and(
        eq(threads.teamId, threadAttachedFolders.teamId),
        eq(threads.id, threadAttachedFolders.threadId),
      ),
    )
    .where(
      and(
        eq(threadAttachedFolders.teamId, viewer.teamId),
        eq(threads.teamId, viewer.teamId),
        eq(threads.ownerUserId, viewer.userId),
        isNull(threads.deletedAt),
        eq(threadAttachedFolders.source, "owner"),
      ),
    );
  const own = new Set(rows.map((r) => r.id));
  const added = folderIds.filter((id) => !own.has(id)).length;
  return added > 0 && own.size + added > MEMBER_FOLDERS_MAX
    ? { error: "folder_limit", scope: "member" }
    : undefined;
}

/** Serializes what a member attaches, across their conversations. Before any row lock. */
export const lockMemberFolders = (tx: KaijuTx, viewer: Viewer) =>
  lockKey(tx, `kaiju.member-folders:${viewer.teamId}:${viewer.userId}`);

/** The caller took {@link lockMemberFolders}, then the row lock of the viewer's own thread. */
export async function attachToThread(
  tx: KaijuTx,
  viewer: Viewer,
  threadId: string,
  folderId: string,
): Promise<AttachRefusal | undefined> {
  const rows = await tx
    .select({ id: threadAttachedFolders.folderId, source: threadAttachedFolders.source })
    .from(threadAttachedFolders)
    .where(
      and(
        eq(threadAttachedFolders.teamId, viewer.teamId),
        eq(threadAttachedFolders.threadId, threadId),
      ),
    );
  if (rows.some((r) => r.id === folderId)) return undefined;
  const refused = await folderRefusal(tx, viewer, folderId);
  if (refused) return refused;
  if (rows.filter((r) => r.source === "owner").length >= ATTACHED_FOLDERS_MAX) {
    return { error: "folder_limit", scope: "conversation" };
  }
  const full = await memberLimitRefusal(tx, viewer, [folderId]);
  if (full) return full;
  await insertOwn(tx, viewer, threadId, [folderId]);
  return undefined;
}

/**
 * Before a conversation is created with `folderIds` (at most 10, distinct): why they can't be
 * attached. Nothing is written, so a refusal leaves no empty conversation. Holds the member's lock.
 */
export async function newThreadFoldersRefusal(
  tx: KaijuTx,
  viewer: Viewer,
  folderIds: readonly string[],
): Promise<AttachRefusal | undefined> {
  if (folderIds.length === 0) return undefined;
  await lockMemberFolders(tx, viewer);
  for (const id of [...folderIds].sort()) {
    const refused = await folderRefusal(tx, viewer, id);
    if (refused) return refused;
  }
  return memberLimitRefusal(tx, viewer, folderIds);
}

/** The folders {@link newThreadFoldersRefusal} allowed, on the thread just created. */
export async function attachAtCreation(
  tx: KaijuTx,
  viewer: Viewer,
  threadId: string,
  folderIds: readonly string[],
): Promise<void> {
  if (folderIds.length > 0) await insertOwn(tx, viewer, threadId, folderIds);
}

async function insertOwn(
  tx: KaijuTx,
  viewer: Viewer,
  threadId: string,
  folderIds: readonly string[],
): Promise<void> {
  // A marked folder the conversation already started with stays as it is.
  const added = await tx
    .insert(threadAttachedFolders)
    .values(
      folderIds.map((folderId) => ({
        teamId: viewer.teamId,
        threadId,
        folderId,
        source: "owner" as const,
        attachedBy: viewer.userId,
      })),
    )
    .onConflictDoNothing()
    .returning({ folderId: threadAttachedFolders.folderId });
  for (const { folderId } of added) {
    await recordAudit(tx, {
      action: "thread.folder_attached",
      teamId: viewer.teamId,
      target: { threadId, folderId },
    });
  }
}

/** Also a marked folder: its row is written only when a conversation starts, so it stays away. */
export async function detachFromThread(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
  folderId: string,
): Promise<void> {
  const gone = await tx
    .delete(threadAttachedFolders)
    .where(
      and(
        eq(threadAttachedFolders.teamId, teamId),
        eq(threadAttachedFolders.threadId, threadId),
        eq(threadAttachedFolders.folderId, folderId),
      ),
    )
    .returning({ id: threadAttachedFolders.folderId });
  if (gone.length === 0) return;
  await recordAudit(tx, {
    action: "thread.folder_detached",
    teamId,
    target: { threadId, folderId },
  });
}

/**
 * The marked folders on a conversation that starts now (AT9); `createThread` calls it for every
 * conversation a member starts. The key-share lock is the one the insert's foreign key takes; here
 * it also makes a folder being archived or deleted count as it is once that is decided. `only`: the ones
 * of these, when the member took some off before the first message (KOBE-1209).
 */
export async function attachMarkedFolders(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
  only?: readonly string[],
): Promise<void> {
  const chosen = only === undefined ? sql`` : sql`AND id = ANY(${`{${only.join(",")}}`}::uuid[])`;
  await tx.execute(sql`
    INSERT INTO thread_attached_folders (team_id, thread_id, folder_id, source)
    SELECT f.team_id, ${threadId}::uuid, f.id, 'marked'
      FROM (SELECT team_id, id FROM projects
             WHERE team_id = ${teamId} AND attach_to_new AND kind = 'folder'
               AND archived_at IS NULL ${chosen}
             ORDER BY id
               FOR KEY SHARE) f
    ON CONFLICT DO NOTHING`);
}

/**
 * A fork starts with the folders its source's owner attached, since its history may rest on them;
 * archived ones are left out (SF7). The marked ones come from the mark, as for any new conversation.
 */
export async function copyThreadFolders(
  tx: KaijuTx,
  viewer: Viewer,
  sourceThreadId: string,
  threadId: string,
): Promise<void> {
  const rows = await tx
    .select({ id: projects.id })
    .from(threadAttachedFolders)
    .innerJoin(
      projects,
      and(
        eq(projects.teamId, threadAttachedFolders.teamId),
        eq(projects.id, threadAttachedFolders.folderId),
      ),
    )
    .where(
      and(
        eq(threadAttachedFolders.teamId, viewer.teamId),
        eq(threadAttachedFolders.threadId, sourceThreadId),
        eq(threadAttachedFolders.source, "owner"),
        isNull(projects.archivedAt),
      ),
    )
    .orderBy(projects.id)
    .for("key share", { of: projects });
  await attachAtCreation(
    tx,
    viewer,
    threadId,
    rows.map((r) => r.id),
  );
}

// ----------------------------------------------------------------------------- lists

export interface FolderOfThread {
  readonly folder: ProjectRow;
  readonly sources: AttachedFolderSource[];
}

const byName = (a: { folder: ProjectRow }, b: { folder: ProjectRow }) =>
  a.folder.name.localeCompare(b.folder.name) || (a.folder.id < b.folder.id ? -1 : 1);

/** A conversation's folders by name: its own, the marked ones and its project's, each once. */
export async function foldersOfThread(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
): Promise<FolderOfThread[]> {
  const own = await tx
    .select({ folder: projects, source: threadAttachedFolders.source })
    .from(threadAttachedFolders)
    .innerJoin(
      projects,
      and(
        eq(projects.teamId, threadAttachedFolders.teamId),
        eq(projects.id, threadAttachedFolders.folderId),
        eq(projects.kind, "folder"),
      ),
    )
    .where(
      and(eq(threadAttachedFolders.teamId, teamId), eq(threadAttachedFolders.threadId, threadId)),
    );
  const viaProject = await tx
    .select({ folder: projects })
    .from(threads)
    .innerJoin(
      projectAttachedFolders,
      and(
        eq(projectAttachedFolders.teamId, threads.teamId),
        eq(projectAttachedFolders.projectId, threads.projectId),
      ),
    )
    .innerJoin(
      projects,
      and(
        eq(projects.teamId, projectAttachedFolders.teamId),
        eq(projects.id, projectAttachedFolders.folderId),
        eq(projects.kind, "folder"),
      ),
    )
    .where(and(eq(threads.teamId, teamId), eq(threads.id, threadId)));
  const out = new Map<string, FolderOfThread>();
  for (const { folder, source } of own) {
    out.set(folder.id, { folder, sources: [source === "owner" ? "conversation" : "marked"] });
  }
  for (const { folder } of viaProject) {
    const entry = out.get(folder.id);
    if (entry) entry.sources.push("project");
    else out.set(folder.id, { folder, sources: ["project"] });
  }
  return [...out.values()].sort(byName);
}

export async function foldersOfProject(
  tx: KaijuTx,
  teamId: string,
  projectId: string,
): Promise<FolderOfThread[]> {
  const rows = await tx
    .select({ folder: projects })
    .from(projectAttachedFolders)
    .innerJoin(
      projects,
      and(
        eq(projects.teamId, projectAttachedFolders.teamId),
        eq(projects.id, projectAttachedFolders.folderId),
        eq(projects.kind, "folder"),
      ),
    )
    .where(
      and(
        eq(projectAttachedFolders.teamId, teamId),
        eq(projectAttachedFolders.projectId, projectId),
      ),
    );
  return rows.map(({ folder }) => ({ folder, sources: ["project" as const] })).sort(byName);
}

const availability = (id: string, mounts: FolderMounts | undefined) => {
  if (mounts === undefined) return {};
  const reason = mounts.left.get(id);
  return {
    available: mounts.mounted.has(id),
    ...(reason === undefined ? {} : { unavailable_reason: reason }),
  };
};

/** The wire shape; `mounts` (only for a conversation's owner) says which are in their sandbox. */
export const toAttachedFolder = (
  { folder, sources }: FolderOfThread,
  mounts?: FolderMounts,
): AttachedFolder => ({
  id: folder.id,
  slug: folder.slug,
  name: folder.name,
  description: folder.description,
  archived_at: folder.archivedAt?.toISOString() ?? null,
  sources: [...sources],
  ...availability(folder.id, mounts),
});

/** What is the same while the same projects have the folder and its mark stays. */
const useRevision = (projectIds: readonly string[], marked: boolean): string =>
  createHash("sha256")
    .update(JSON.stringify([[...projectIds].sort(), marked]))
    .digest("hex");

/** Used nowhere: what archiving or deleting without `confirmed_use` stands for. */
const UNUSED = useRevision([], false);

/**
 * SF7, SF8 (KOBE-1210): whether the folder is used as the member saw it when they confirmed. `use`
 * was read under the folder's row lock (`for update`), which attaching (`share`) and marking (`no key
 * update`) wait for, so it holds until the change commits.
 */
export const confirmsUse = (use: FolderUsedInResponse, confirmed: string | undefined): boolean =>
  use.revision === (confirmed ?? UNUSED);

/**
 * UI5, SF7, SF8: the projects a folder is attached to, and its mark. Nothing about conversations,
 * not even a count.
 */
export async function folderUsedIn(
  tx: KaijuTx,
  { teamId, id: folderId, attachToNew }: ProjectRow,
): Promise<FolderUsedInResponse> {
  const rows = await tx
    .select({ id: projects.id, name: projects.name, archivedAt: projects.archivedAt })
    .from(projectAttachedFolders)
    .innerJoin(
      projects,
      and(
        eq(projects.teamId, projectAttachedFolders.teamId),
        eq(projects.id, projectAttachedFolders.projectId),
      ),
    )
    .where(
      and(eq(projectAttachedFolders.teamId, teamId), eq(projectAttachedFolders.folderId, folderId)),
    )
    .orderBy(projects.name, projects.id);
  return {
    attach_to_new: attachToNew,
    revision: useRevision(
      rows.map((r) => r.id),
      attachToNew,
    ),
    projects: rows.map((r) => ({
      id: r.id,
      name: r.name,
      archived_at: r.archivedAt?.toISOString() ?? null,
    })),
  };
}

// ----------------------------------------------------------------------------- the mark (AT9)

/**
 * Serializes the Workspace's marked folders, then locks the rows a marking changes: the folder and
 * the one it replaces, in id order, like every path that locks several folders. `no key update` is
 * what the updates take themselves; it never makes a starting conversation wait, whose marked
 * folders take `key share`, and no folder can be archived meanwhile.
 */
export async function lockForMarking(
  tx: KaijuTx,
  teamId: string,
  folderIds: readonly string[],
): Promise<void> {
  await lockKey(tx, `kaiju.marked-folders:${teamId}`);
  await tx
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.teamId, teamId), inArray(projects.id, [...folderIds])))
    .orderBy(projects.id)
    .for("no key update");
}

const setMark = (tx: KaijuTx, teamId: string, folderId: string, attachToNew: boolean) =>
  tx
    .update(projects)
    .set({ attachToNew, updatedAt: new Date() })
    .where(and(eq(projects.teamId, teamId), eq(projects.id, folderId)));

/**
 * Whether the member may take the mark from a marked folder to give it to another: an owner of it,
 * or a Workspace admin (Chris, 2027-01-01), like taking the mark away. The right to mark the other
 * folder is not enough. The one place of this rule; read after {@link lockForMarking}, so it is
 * the member's role at the moment of the change.
 */
const replaceable = async (tx: KaijuTx, viewer: Viewer, folderId: string): Promise<boolean> =>
  (await loadAccess(tx, viewer, folderId))?.can.manage === true;

/**
 * Marks the folder, and in the same step takes the mark from `replace`. Refused with the folders
 * marked now when there is no room and `replace` is not one of them, and when the marked folders
 * would together hold more than `maxBytes`, and when `replace` is not the member's to replace
 * ({@link replaceable}). The caller took {@link lockForMarking} and checked
 * `manage` after it.
 */
export async function markFolder(
  tx: KaijuTx,
  viewer: Viewer,
  access: ProjectAccess,
  replace: string | undefined,
  maxBytes: number,
): Promise<MarkRefusal | undefined> {
  const { teamId, id, kind, archivedAt, attachToNew } = access.project;
  if (kind !== "folder") return { error: "not_a_folder" };
  if (archivedAt !== null) return { error: "folder_archived" };
  if (attachToNew) return undefined;
  const rows = await tx
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(eq(projects.teamId, teamId), eq(projects.attachToNew, true), ne(projects.id, id)))
    .orderBy(projects.name, projects.id);
  // After the folder rows: nobody adds to another marked folder between this sum and the mark.
  await lockMarkedSizes(tx, teamId);
  const sizes = await folderSizes(tx, teamId, [id, ...rows.map((r) => r.id)]);
  const marked = rows.map((r) => ({ ...r, size_bytes: sizes.get(r.id) ?? 0 }));
  const replaces = marked.find((f) => f.id === replace)?.id;
  if (replaces !== undefined && !(await replaceable(tx, viewer, replaces))) {
    return { error: "marked_folder_not_yours" };
  }
  if (replaces === undefined && marked.length >= MARKED_FOLDERS_MAX) {
    const offered = [];
    for (const f of marked) {
      offered.push({ ...f, can_replace: await replaceable(tx, viewer, f.id) });
    }
    return { error: "marked_folder_limit", folders: offered };
  }
  const beside = marked.filter((f) => f.id !== replaces);
  const sizeBytes = sizes.get(id) ?? 0;
  if (beside.reduce((n, f) => n + f.size_bytes, sizeBytes) > maxBytes) {
    return { error: "marked_folder_size", limitBytes: maxBytes, sizeBytes, folders: beside };
  }
  if (replaces !== undefined) {
    await setMark(tx, teamId, replaces, false);
    await recordAudit(tx, {
      action: "project.attach_to_new_changed",
      teamId,
      target: { projectId: replaces, attachToNew: false, reason: "replaced" },
    });
  }
  await setMark(tx, teamId, id, true);
  await recordAudit(tx, {
    action: "project.attach_to_new_changed",
    teamId,
    target: { projectId: id, attachToNew: true },
  });
  return undefined;
}

/** What the marked folders hold beside the limit, and this one. */
export async function attachToNewState(
  tx: KaijuTx,
  { teamId, id, attachToNew }: ProjectRow,
  limitBytes: number,
): Promise<AttachToNewState> {
  const marked = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.teamId, teamId), eq(projects.attachToNew, true)));
  const ids = marked.map((f) => f.id);
  const sizes = await folderSizes(tx, teamId, [...new Set([id, ...ids])]);
  return {
    marked: attachToNew,
    size_bytes: sizes.get(id) ?? 0,
    marked_bytes: ids.reduce((n, f) => n + (sizes.get(f) ?? 0), 0),
    limit_bytes: limitBytes,
  };
}

export async function unmarkFolder(tx: KaijuTx, access: ProjectAccess): Promise<void> {
  const { teamId, id, attachToNew } = access.project;
  if (!attachToNew) return;
  await setMark(tx, teamId, id, false);
  await recordAudit(tx, {
    action: "project.attach_to_new_changed",
    teamId,
    target: { projectId: id, attachToNew: false, reason: "unmarked" },
  });
}
