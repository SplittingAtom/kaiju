import { and, eq, ne, projects, sql, type KaijuTx } from "@kaiju/db";
import { MARKED_FOLDERS_MAX_BYTES } from "@kaiju/protocol";
import { folderSizes } from "./member-folders.js";
import type { ProjectMounts } from "./mounts.js";

/**
 * What the folders marked Attach to new conversations may hold together (KOBE-1208). Every member's
 * sandbox gets a copy of them, so a marked folder that grows past the limit would drop another one
 * from everybody's sandbox. Marking refuses it (`markFolder`), and so does every write that makes a
 * marked folder larger: `writeCommit` calls {@link checkMarkedFolders} for all of them. The rule of
 * the mount (`member-folders.ts`) stays as the safety net.
 */

/** The write is refused; thrown so that its transaction rolls back. */
export class MarkedFoldersFull extends Error {
  constructor(readonly limitBytes: number) {
    super("over the limit of the folders marked for new conversations");
  }
}

/** The install's limit; `mounts` carries it. */
export const markedMaxBytesOf = (
  mounts: Pick<ProjectMounts, "markedFoldersMaxBytes"> | undefined,
): number => mounts?.markedFoldersMaxBytes ?? MARKED_FOLDERS_MAX_BYTES;

/**
 * Held to the end of the transaction by whoever adds to the marked folders' bytes, so that two of
 * them never both see room for one.
 *
 * Lock order of a transaction that changes a project's files or marks a folder: folder rows, then
 * this, then the audit log (every audit row takes its site-wide lock), then the team's storage
 * (`checkLimitsAfterWrite`, `checkTeamStorage`), which is always the last lock. So nothing is
 * audited before `writeCommit` or `markFolder`; Promote to project may, as a new project is never
 * marked. Other rows a write waits for (the member's workspace, the thread, the run) come before
 * the audit log too. `lockTeamStorage` has the rule for writes outside projects (KOBE-1219).
 */
export const lockMarkedSizes = (tx: KaijuTx, teamId: string) =>
  tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`kaiju.marked-folder-bytes:${teamId}`}, 0))`,
  );

export interface Growth {
  readonly teamId: string;
  readonly projectId: string;
  /** The bytes of its files before and after the write. */
  readonly before: number;
  readonly after: number;
  readonly maxBytes: number;
}

/**
 * Throws {@link MarkedFoldersFull} when the write makes a marked folder larger and the marked ones
 * too large together. A write that leaves it as large or smaller always passes. `early`: before
 * bytes move, without the lock; `writeCommit` checks again. Its caller holds the project's row, so
 * the mark can't change meanwhile.
 */
export async function checkMarkedFolders(tx: KaijuTx, write: Growth, early = false): Promise<void> {
  const { teamId, projectId, before, after, maxBytes } = write;
  if (after <= before) return;
  const [project] = await tx
    .select({ marked: projects.attachToNew })
    .from(projects)
    .where(and(eq(projects.teamId, teamId), eq(projects.id, projectId)));
  if (project?.marked !== true) return;
  if (!early) await lockMarkedSizes(tx, teamId);
  const others = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(eq(projects.teamId, teamId), eq(projects.attachToNew, true), ne(projects.id, projectId)),
    );
  const sizes = await folderSizes(
    tx,
    teamId,
    others.map((f) => f.id),
  );
  const held = [...sizes.values()].reduce((n, bytes) => n + bytes, 0);
  if (held + after > maxBytes) throw new MarkedFoldersFull(maxBytes);
}
