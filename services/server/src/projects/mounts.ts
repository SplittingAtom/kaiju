import { randomUUID } from "node:crypto";
import {
  and,
  eq,
  inArray,
  projectFiles,
  projects,
  projectTreeEntries,
  sql,
  withTeam,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import {
  MARKED_FOLDERS_MAX_BYTES,
  PROJECT_MOUNTS_MAX_PER_MEMBER,
  PROJECT_WORKSPACE_DIR,
} from "@kaiju/protocol";
import type { Logger } from "pino";
import type { WorkspaceSync } from "../workspace-sync/service.js";
import { listLive, lockWorkspace, tryLockWorkspace } from "../workspace-sync/store.js";
import { viewableBy } from "./access.js";
import { isCurrent } from "./file-versions.js";
import { folderMounts } from "./member-folders.js";
import { notifyTeamWorkspaces } from "../event-stream/access.js";
import { fitsMount, mountPathOf } from "./paths.js";

/**
 * Project files in members' workspaces (KOBE-162, ac-1; mechanism and why in
 * docs/ledger/KOBE-162.md). The workspace of each (team, user) is a manifest the sandbox pulls
 * from; the `projects/` area of it is server-owned and read-only to the sandbox. This module keeps
 * that area equal to "the files of the projects this user has open" (Workspaces MT1, KOBE-578):
 * the projects where they own a thread that is not in Trash, or hold a checkout, or that they
 * created and have no thread in yet (PF5, KOBE-586), and may still view. A checked-out project's rows are the member's working copy (KOBE-579): reconcile neither
 * writes nor deletes anything under its folder. Shared folders attached to those conversations or
 * their projects mount the same way, read-only (KOBE-1208); a folder has no checkouts.
 *
 * - {@link ProjectMounts.reconcileUser} makes one user's `projects/` rows exactly that set: puts
 *   what is missing or changed (pointing at the project file's own object, so nothing is copied),
 *   deletes what no longer belongs (a removed member, a deleted file, a project that was left).
 *   It is idempotent and a no-op when nothing differs, so it runs at every run start (the
 *   authoritative refresh) and after any change that affects a user.
 * - {@link ProjectMounts.projectChanged} does that for everyone who has the project open (file
 *   added or removed), all but the member who did it in the background;
 *   {@link ProjectMounts.reconcileUsers} for named users (member removed, thread created, moved,
 *   trashed or restored).
 *
 * Failures are logged and never thrown to the caller: the next run start reconciles again, and so
 * does the periodic check (`mount-check.ts`).
 */
export interface ProjectMounts {
  /** Binds the workspace store once it exists (it is built after the server deps). */
  use(sync: WorkspaceSync): void;
  readonly enabled: boolean;
  /** What folders a member has only because they were marked may hold together (KOBE-1208). */
  readonly markedFoldersMaxBytes: number;
  /** The bound workspace store (KOBE-579: a commit repoints the committer's rows), if any. */
  readonly workspace: WorkspaceSync | undefined;
  /** The reconcile methods resolve true only when every workspace was brought in line. */
  reconcileUser(
    teamId: string,
    userId: string,
    /** How long it may wait for each lock, such as a busy workspace's (a Postgres duration). */
    options?: { readonly lockTimeout?: string },
  ): Promise<boolean>;
  reconcileUsers(teamId: string, userIds: readonly string[]): Promise<boolean>;
  /**
   * After a member's request changed the project's files, or where a folder is attached (KOBE-1208):
   * brings that member's own workspace in line (in the background too when it is busy, so the
   * request is always answered), then everyone else's in the background, so the
   * request takes the same time for 2 members and for 200. One project at a time per replica, and
   * changes that come in meanwhile share one more pass. Anyone not reached yet gets the change at
   * their next run start, which reconciles them itself, or at the periodic check (AT8).
   */
  projectChanged(teamId: string, projectId: string, byUserId: string): Promise<void>;
  /**
   * The same for named members, for a change that leaves nothing to find them by: a deleted
   * project's (`membersOf`, read in the transaction that deletes it).
   */
  membersChanged(teamId: string, userIds: readonly string[], byUserId: string): Promise<void>;
  /** Queues what failed on this replica since the last call; every check interval. */
  retryFailed(): void;
  /** The periodic check's members (`mount-check.ts`), {@link CHECK_BATCH} at once. */
  checkUsers(teamId: string, userIds: readonly string[]): Promise<void>;
  /** Resolves when nothing is left of what {@link projectChanged} started (tests). */
  settled(): Promise<void>;
  /** Every member of the team: a project's members mode changed, so who lost access is not listed by it. */
  reconcileTeam(teamId: string): Promise<boolean>;
  /** In the caller's transaction: the same as {@link reconcileUser} (for tests and run start). */
  reconcileUserIn(tx: KaijuTx, teamId: string, userId: string): Promise<void>;
}

interface Desired {
  readonly sha256: string;
  readonly size: number;
  readonly blobKey: string;
  readonly mtimeMs: number;
  /** The head tree's bit (KOBE-579): a mount matches the tree a checkout diffs against. */
  readonly executable: boolean;
}

const AREA = `${PROJECT_WORKSPACE_DIR}/`;
/**
 * More than any one user may hold (20 projects of 500 files and 20 folders of 1,000, and the
 * creator's new projects); a runaway diff stops here.
 */
const LIST_LIMIT = 50_000;
/** Users reconciled at once after a project-wide change that the caller waits for. */
const BATCH = 8;
/** The same in the background: less than half of the pool (10), so requests still get a connection. */
const BACKGROUND_BATCH = 4;
/** The periodic check's, which can run beside a background pass. */
const CHECK_BATCH = 2;
/**
 * How long a background update waits for a member's workspace before it goes on with the others.
 * That member is tried again at the next check.
 */
const BACKGROUND_LOCK_TIMEOUT = "5s";
/**
 * The same for the member whose request made the change (KOBE-1203): the change is stored already,
 * so their answer waits no longer than this; the background pass then does theirs too.
 */
const OWN_LOCK_TIMEOUT = "2s";

/** The workspace setting that caps a member's open projects (MT3); absent or invalid = 20. */
export const MOUNTS_MAX_SETTING = "projects.max_mounted_per_member";

/**
 * The projects open for `userId` (MT1): their own threads not in Trash, plus their checkouts,
 * plus the projects they created while they have no thread of their own in them, in Trash or not
 * (PF5, KOBE-586: a new project mounts for its creator at once; their first conversation in it
 * hands the mount over to the thread rule; never a shared folder, which mounts where it is
 * attached, KOBE-1208: `member-folders.ts`), limited to projects they may view; nothing once they left the team or were deactivated (MT4). `excludeThreadId` leaves one
 * thread out (a move asks what stays open without it); `creatorRule: false` leaves the PF5 creator
 * mounts out (the cap, MT3). `checkedOut` = the subset with a checkout.
 */
export async function openProjects(
  tx: KaijuTx,
  teamId: string,
  userId: string,
  options: { excludeThreadId?: string; creatorRule?: boolean } = {},
): Promise<{ ids: Set<string>; checkedOut: Set<string> }> {
  const exclude = options.excludeThreadId ?? null;
  const creator = options.creatorRule !== false;
  const res = await tx.execute<{ id: string; checked_out: boolean }>(sql`
    SELECT p.id,
           EXISTS (SELECT 1 FROM project_checkouts c
                    WHERE c.team_id = p.team_id AND c.project_id = p.id
                      AND c.user_id = ${userId}) AS checked_out
      FROM projects p
     WHERE p.team_id = ${teamId}
       AND EXISTS (SELECT 1 FROM team_members t WHERE t.team_id = p.team_id AND t.user_id = ${userId})
       AND EXISTS (SELECT 1 FROM users u WHERE u.id = ${userId} AND u.deactivated_at IS NULL)
       AND ${viewableBy(userId)}
       AND (EXISTS (SELECT 1 FROM threads th
                     WHERE th.team_id = ${teamId} AND th.project_id = p.id
                       AND th.owner_user_id = ${userId} AND th.deleted_at IS NULL
                       AND (${exclude}::uuid IS NULL OR th.id <> ${exclude}::uuid))
            OR EXISTS (SELECT 1 FROM project_checkouts c
                        WHERE c.team_id = p.team_id AND c.project_id = p.id
                          AND c.user_id = ${userId})
            OR (${creator}::boolean AND p.created_by = ${userId} AND p.kind <> 'folder'
                AND NOT EXISTS (SELECT 1 FROM threads th
                                 WHERE th.team_id = ${teamId} AND th.project_id = p.id
                                   AND th.owner_user_id = ${userId}
                                   AND (${exclude}::uuid IS NULL OR th.id <> ${exclude}::uuid))))`);
  return {
    ids: new Set(res.rows.map((r) => r.id)),
    checkedOut: new Set(res.rows.filter((r) => r.checked_out).map((r) => r.id)),
  };
}

/** The workspace's cap on open projects per member (MT3): the team setting, else the default. */
export async function mountLimit(tx: KaijuTx, teamId: string): Promise<number> {
  const res = await tx.execute<{ v: unknown }>(sql`
    SELECT settings -> ${MOUNTS_MAX_SETTING} AS v FROM teams WHERE id = ${teamId}`);
  const v = res.rows[0]?.v;
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0
    ? v
    : PROJECT_MOUNTS_MAX_PER_MEMBER;
}

/**
 * The limit when opening `projectId` for `userId` would pass the cap (a new project conversation,
 * MT3: `too_many_mounts`); undefined when allowed (already open, or room left). `movingThreadId`:
 * the thread being moved no longer keeps its old project open.
 */
export async function mountCapRefusal(
  tx: KaijuTx,
  viewer: { teamId: string; userId: string },
  projectId: string,
  movingThreadId?: string,
): Promise<number | undefined> {
  // A creator's mount without a conversation (PF5) neither counts nor exempts: the cap is on
  // conversation and checkout mounts, as before KOBE-586.
  const now = await openProjects(tx, viewer.teamId, viewer.userId, { creatorRule: false });
  if (now.ids.has(projectId)) return undefined;
  const { ids } =
    movingThreadId === undefined
      ? now
      : await openProjects(tx, viewer.teamId, viewer.userId, {
          excludeThreadId: movingThreadId,
          creatorRule: false,
        });
  const limit = await mountLimit(tx, viewer.teamId);
  return ids.size >= limit ? limit : undefined;
}

interface Mounts {
  readonly wanted: Map<string, Desired>;
  /** Folders (`projects/<slug>/`) of the member's checkouts: their rows are never touched. */
  readonly working: readonly string[];
  /**
   * Files left out because their mounted path is too long (rows from before KOBE-780), by
   * project id: one such row must not stop every other file reaching the member.
   */
  readonly skipped: ReadonlyMap<string, number>;
}

/**
 * What is mounted, and which of it is a working copy: the open projects, then the shared folders
 * attached to the member's conversations and their projects that fit (`member-folders.ts`, AT4).
 */
async function mountedFor(tx: KaijuTx, teamId: string, userId: string, markedMaxBytes: number) {
  const { ids, checkedOut } = await openProjects(tx, teamId, userId);
  const folders = await folderMounts(tx, teamId, userId, markedMaxBytes);
  for (const id of folders.mounted) ids.add(id);
  return { ids, checkedOut };
}

/** The files a user should see, by mount path, and the checked-out folders to leave alone. */
async function desiredFor(
  tx: KaijuTx,
  teamId: string,
  userId: string,
  markedMaxBytes: number,
): Promise<Mounts> {
  const wanted = new Map<string, Desired>();
  const skipped = new Map<string, number>();
  const { ids, checkedOut } = await mountedFor(tx, teamId, userId, markedMaxBytes);
  const working: string[] = [];
  if (checkedOut.size > 0) {
    const rows = await tx
      .select({ slug: projects.slug })
      .from(projects)
      .where(and(eq(projects.teamId, teamId), inArray(projects.id, [...checkedOut])));
    for (const r of rows) working.push(`${AREA}${r.slug}/`);
  }
  const mounted = [...ids].filter((id) => !checkedOut.has(id));
  if (mounted.length === 0) return { wanted, working, skipped };
  const rows = await tx
    .select({
      projectId: projects.id,
      slug: projects.slug,
      path: projectFiles.path,
      sha256: projectFiles.sha256,
      size: projectFiles.sizeBytes,
      blobRef: projectFiles.blobRef,
      addedAt: projectFiles.addedAt,
      executable: projectTreeEntries.executable,
    })
    .from(projectFiles)
    .innerJoin(
      projects,
      and(eq(projects.teamId, projectFiles.teamId), eq(projects.id, projectFiles.projectId)),
    )
    .leftJoin(
      projectTreeEntries,
      and(
        eq(projectTreeEntries.teamId, projectFiles.teamId),
        eq(projectTreeEntries.projectId, projectFiles.projectId),
        eq(projectTreeEntries.path, projectFiles.path),
        isCurrent("project_tree_entries"),
      ),
    )
    .where(and(eq(projectFiles.teamId, teamId), inArray(projectFiles.projectId, mounted)));
  for (const r of rows) {
    if (!fitsMount(r.slug, r.path)) {
      skipped.set(r.projectId, (skipped.get(r.projectId) ?? 0) + 1);
      continue;
    }
    wanted.set(mountPathOf(r.slug, r.path), {
      sha256: r.sha256,
      size: r.size,
      blobKey: r.blobRef,
      mtimeMs: r.addedAt.getTime(),
      executable: r.executable ?? false,
    });
  }
  return { wanted, working, skipped };
}

async function diff(tx: KaijuTx, teamId: string, userId: string, markedMaxBytes: number) {
  const { wanted, working, skipped } = await desiredFor(tx, teamId, userId, markedMaxBytes);
  const current = new Map(
    (await listLive(tx, { teamId, userId }, AREA, LIST_LIMIT))
      .filter((e) => !working.some((dir) => e.path.startsWith(dir)))
      .map((e) => [e.path, e]),
  );
  const puts = [...wanted].filter(([path, want]) => {
    const have = current.get(path);
    return (
      have?.sha256 !== want.sha256 ||
      have.blobKey !== want.blobKey ||
      have.executable !== want.executable
    );
  });
  const deletes = [...current.keys()].filter((path) => !wanted.has(path));
  return { puts, deletes, skipped };
}

type Warn = Pick<Logger, "warn">;

/** True when it changed anything. */
async function reconcile(
  tx: KaijuTx,
  sync: WorkspaceSync,
  teamId: string,
  userId: string,
  markedMaxBytes: number,
  log: Warn,
): Promise<boolean> {
  const owner = { teamId, userId };
  // Locked before reading. Someone else holding it may be about to write what they read before the
  // latest change, so "nothing to do" would be wrong: wait for them, then read.
  const lock = await tryLockWorkspace(tx, owner);
  if (lock === "busy") await lockWorkspace(tx, owner);
  const first = await diff(tx, teamId, userId, markedMaxBytes);
  for (const [projectId, files] of first.skipped) {
    // Ids and counts only (no paths in logs); the project's Files list marks them for its owner.
    log.warn(
      { teamId, projectId, files },
      "project files: skipped files whose path is too long to mount",
    );
  }
  if (first.puts.length + first.deletes.length === 0) return false;
  // Their first files: the row to lock did not exist, so what was read above may have changed.
  if (lock === "none") await lockWorkspace(tx, owner);
  const { puts, deletes } =
    lock === "none" ? await diff(tx, teamId, userId, markedMaxBytes) : first;
  for (const [path, want] of puts) {
    await sync.putServerFile(
      tx,
      owner,
      {
        path,
        sha256: want.sha256,
        size: want.size,
        blobKey: want.blobKey,
        mtimeMs: want.mtimeMs,
        executable: want.executable,
      },
      "projects",
    );
  }
  for (const path of deletes) await sync.deleteServerFile(tx, owner, path);
  return puts.length + deletes.length > 0;
}

/**
 * Everyone whose workspace the project's files concern: who has it open (MT1: a thread of their
 * own not in Trash, or a checkout; its creator, PF5), for a shared folder who has a conversation it
 * is attached to, itself or through its project (KOBE-1208), and whoever still holds a live row under its folder (mounted
 * under an older rule, or a removal whose reconcile was missed). The second set matters for file
 * removal: the object is deleted only once no workspace names it.
 * It needs the project's row: whoever deletes the project calls this first, in the same
 * transaction, and passes the result to {@link ProjectMounts.membersChanged}.
 */
export async function membersOf(tx: KaijuTx, teamId: string, projectId: string): Promise<string[]> {
  const res = await tx.execute<{ user_id: string }>(sql`
    SELECT owner_user_id AS user_id FROM threads
     WHERE team_id = ${teamId} AND project_id = ${projectId} AND deleted_at IS NULL
    UNION
    SELECT user_id FROM project_checkouts WHERE team_id = ${teamId} AND project_id = ${projectId}
    UNION
    SELECT created_by AS user_id FROM projects WHERE team_id = ${teamId} AND id = ${projectId}
    UNION
    SELECT t.owner_user_id AS user_id FROM thread_attached_folders a
      JOIN threads t ON t.team_id = a.team_id AND t.id = a.thread_id
     WHERE a.team_id = ${teamId} AND a.folder_id = ${projectId}
       AND t.team_id = ${teamId} AND t.deleted_at IS NULL
    UNION
    SELECT t.owner_user_id AS user_id FROM project_attached_folders a
      JOIN threads t ON t.team_id = a.team_id AND t.project_id = a.project_id
     WHERE a.team_id = ${teamId} AND a.folder_id = ${projectId}
       AND t.team_id = ${teamId} AND t.deleted_at IS NULL
    UNION
    SELECT DISTINCT f.user_id FROM workspace_files f
      JOIN projects p ON p.team_id = f.team_id AND p.id = ${projectId}
     WHERE f.team_id = ${teamId} AND NOT f.deleted
       AND starts_with(f.path, ${AREA} || p.slug || '/')`);
  return res.rows.map((r) => r.user_id);
}

/** Members to bring in line, found when it is their turn. */
interface Work {
  readonly teamId: string;
  readonly users: () => Promise<readonly string[]>;
}

export function createProjectMounts(
  db: KaijuDb,
  log: Pick<Logger, "warn">,
  markedFoldersMaxBytes = MARKED_FOLDERS_MAX_BYTES,
): ProjectMounts {
  let sync: WorkspaceSync | undefined;
  const waiting = new Map<string, Work>();
  /** What failed since the last check, a member or a whole change; a success takes a member out. */
  const failed = new Map<string, Work>();
  const userKey = (teamId: string, userId: string) => `user:${teamId}:${userId}`;

  const reconcileUsers = async (
    teamId: string,
    userIds: readonly string[],
    options: { readonly batch?: number; readonly lockTimeout?: string } = {},
  ): Promise<{ readonly ok: boolean; readonly changed: boolean }> => {
    const store = sync;
    const { batch = BATCH, lockTimeout } = options;
    let ok = true;
    let changed = false;
    if (!store) return { ok, changed };
    for (let i = 0; i < userIds.length; i += batch) {
      await Promise.all(
        userIds.slice(i, i + batch).map(async (userId) => {
          try {
            const wrote = await withTeam(db, teamId, async (tx) => {
              if (lockTimeout !== undefined) {
                await tx.execute(sql`SELECT set_config('lock_timeout', ${lockTimeout}, true)`);
              }
              return reconcile(tx, store, teamId, userId, markedFoldersMaxBytes, log);
            });
            changed ||= wrote;
            failed.delete(userKey(teamId, userId));
          } catch (err) {
            ok = false;
            failed.set(userKey(teamId, userId), {
              teamId,
              users: () => Promise.resolve([userId]),
            });
            log.warn({ err, teamId }, "project files: could not update a workspace");
          }
        }),
      );
    }
    return { ok, changed };
  };
  /** Open Files panels list their Projects rows again (KOBE-599); best effort. */
  const tellPanels = async (teamId: string) => {
    try {
      await withTeam(db, teamId, (tx) => notifyTeamWorkspaces(tx, teamId));
    } catch (err) {
      log.warn({ err, teamId }, "project files: could not tell open panels");
    }
  };
  const projectUsers = (teamId: string, projectId: string) => () =>
    withTeam(db, teamId, (tx) => membersOf(tx, teamId, projectId));

  let working: Promise<void> | undefined;
  /** Requests still bringing their own member in line before they queue the others. */
  let starting = 0;
  const drain = async () => {
    for (let next = [...waiting][0]; next !== undefined; next = [...waiting][0]) {
      const [key, work] = next;
      // Taken off before it is read: a change from here on asks for another pass.
      waiting.delete(key);
      try {
        await reconcileUsers(work.teamId, await work.users(), {
          batch: BACKGROUND_BATCH,
          lockTimeout: BACKGROUND_LOCK_TIMEOUT,
        });
        await tellPanels(work.teamId);
      } catch (err) {
        failed.set(key, work);
        log.warn(
          { err, teamId: work.teamId },
          "project files: could not list the members to update",
        );
      }
    }
    // In the same step as the empty check, so no change falls between the two.
    working = undefined;
  };
  /** `byUserId`'s own files now, unless their workspace is busy; everyone else's in the background. */
  const changedBy = async (byUserId: string, key: string, work: Work) => {
    if (!sync) return;
    starting += 1;
    try {
      await reconcileUsers(work.teamId, [byUserId], { lockTimeout: OWN_LOCK_TIMEOUT });
    } finally {
      waiting.set(key, work);
      // `work` may not list them (a change that took the files away from them).
      const own = userKey(work.teamId, byUserId);
      const late = failed.get(own);
      if (late !== undefined) {
        failed.delete(own);
        waiting.set(own, late);
      }
      working ??= drain();
      starting -= 1;
    }
  };

  return {
    markedFoldersMaxBytes,
    use: (store) => {
      sync = store;
    },
    get enabled() {
      return sync !== undefined;
    },
    get workspace() {
      return sync;
    },
    reconcileUsers: async (teamId, userIds) => (await reconcileUsers(teamId, userIds)).ok,
    reconcileUser: async (teamId, userId, options) =>
      (await reconcileUsers(teamId, [userId], options)).ok,
    async reconcileTeam(teamId) {
      if (!sync) return true;
      try {
        const users = await withTeam(db, teamId, async (tx) => {
          const res = await tx.execute<{ user_id: string }>(
            sql`SELECT user_id FROM team_members WHERE team_id = ${teamId}`,
          );
          return res.rows.map((r) => r.user_id);
        });
        const { ok } = await reconcileUsers(teamId, users);
        await tellPanels(teamId);
        return ok;
      } catch (err) {
        log.warn({ err, teamId }, "project files: could not list the team to update");
        return false;
      }
    },
    projectChanged: (teamId, projectId, byUserId) =>
      changedBy(byUserId, `project:${teamId}:${projectId}`, {
        teamId,
        users: projectUsers(teamId, projectId),
      }),
    membersChanged: (teamId, userIds, byUserId) =>
      changedBy(byUserId, `members:${teamId}:${randomUUID()}`, {
        teamId,
        users: () => Promise.resolve(userIds),
      }),
    retryFailed: () => {
      for (const [key, work] of failed) waiting.set(key, work);
      failed.clear();
      if (waiting.size > 0) working ??= drain();
    },
    async checkUsers(teamId, userIds) {
      const { changed } = await reconcileUsers(teamId, userIds, {
        batch: CHECK_BATCH,
        lockTimeout: BACKGROUND_LOCK_TIMEOUT,
      });
      if (changed) await tellPanels(teamId);
    },
    settled: async () => {
      while (starting > 0 || working !== undefined) {
        await (working ?? new Promise((r) => setTimeout(r, 5)));
      }
    },
    async reconcileUserIn(tx, teamId, userId) {
      if (sync) await reconcile(tx, sync, teamId, userId, markedFoldersMaxBytes, log);
    },
  };
}
