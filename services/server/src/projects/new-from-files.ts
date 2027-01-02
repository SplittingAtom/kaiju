import { isLegalHoldViolation, type KaijuTx } from "@kaiju/db";
import type { WorkspaceOwner } from "../workspace-sync/keys.js";
import { decide, teamRoleFor, type ProjectRow } from "./access.js";
import { fitsMount } from "./paths.js";
import { auditCreated, createProject, type CreatedFrom } from "./repository.js";
import { checkLimitsAfterWrite, OverLimit, type TeamLimits } from "./storage.js";
import { writeCommit, type Tree } from "./tree.js";

/**
 * The write step of a project or shared folder made from files that exist already: Promote to
 * project (KOBE-586), Share with workspace and Copy to a new shared folder (KOBE-1205). Their bytes
 * are stored before (`copy-loop.ts`).
 */

export type NewFromFilesRefusal =
  | "not_found"
  | "forbidden"
  | "outside_my_files"
  | "not_a_folder"
  | "empty_folder"
  | "too_many_files"
  | "file_too_large"
  | "invalid_path"
  | "conflict_file"
  | "quota_exceeded"
  | "legal_hold"
  | "slug_taken"
  /** Not the files the member was told of (KOBE-1206). */
  | "files_changed"
  | "changed"
  | "storage_failed"
  /** Copy to a new shared folder: the source is a Repo, or a shared folder already. */
  | "repo"
  | "shared_folder";

export type NewFromFiles =
  | { readonly status: "created"; readonly project: ProjectRow }
  | {
      readonly status: "refused";
      readonly error: NewFromFilesRefusal;
      /** The file (relative to the folder) a path or size refusal names. */
      readonly path?: string;
      readonly limit?: "bytes" | "objects";
    };

export type Refused = Extract<NewFromFiles, { readonly status: "refused" }>;

export const refused = (
  error: NewFromFilesRefusal,
  extra: { path?: string; limit?: "bytes" | "objects" } = {},
): Refused => ({ status: "refused", error, ...extra });

/** A path too long under the slug the project got (KOBE-780); rolls the project back. */
class PathTooLong extends Error {
  constructor(readonly path: string) {
    super("path too long once mounted");
  }
}

/**
 * Creates it with its one version, in a savepoint: a refusal leaves nothing. Every row is written
 * and `removes` done before the first audit row, whose lock holds up the whole install; the team's
 * storage is checked last (`lockMarkedSizes` has the order).
 */
export async function createFromFiles(
  tx: KaijuTx,
  owner: WorkspaceOwner,
  input: {
    readonly id: string;
    readonly name: string;
    readonly kind: "folder" | undefined;
    readonly from?: CreatedFrom;
    readonly tree: Tree;
    readonly message: string;
    readonly limits: TeamLimits;
    /** What the team holds more once this is written. */
    readonly added: { readonly bytes: number; readonly objects: number };
    /** What a move takes out of the source, and its audit row. */
    readonly removes?: {
      readonly write: (sp: KaijuTx) => Promise<void>;
      readonly audit: (sp: KaijuTx) => Promise<void>;
    };
  },
): Promise<NewFromFiles> {
  const { id, kind, tree } = input;
  // The bytes took their time: the right to create is asked for again.
  const role = await teamRoleFor(tx, owner.teamId, owner.userId);
  if (role === null || !decide(role, undefined).can.create) return refused("forbidden");
  try {
    return await tx.transaction(async (sp): Promise<NewFromFiles> => {
      const created = await createProject(
        sp,
        owner,
        { name: input.name, ...(kind === undefined ? {} : { kind }) },
        { id, audit: false },
      );
      if (!created.ok) return refused("slug_taken");
      const { row } = created.value;
      // A taken slug gets a suffix (`-2` ...): every path must fit under the slug it got.
      const tooLong = [...tree.keys()].find((path) => !fitsMount(row.slug, path));
      if (tooLong !== undefined) throw new PathTooLong(tooLong);
      await writeCommit(sp, {
        teamId: owner.teamId,
        projectId: id,
        tree,
        author: { userId: owner.userId, kind: "user" },
        message: input.message,
        beforeAudit: async () => {
          await input.removes?.write(sp);
          await auditCreated(sp, row, input.from);
        },
      });
      await input.removes?.audit(sp);
      await checkLimitsAfterWrite(sp, owner.teamId, input.limits, input.added);
      return { status: "created", project: row };
    });
  } catch (err) {
    if (isLegalHoldViolation(err)) return refused("legal_hold");
    if (err instanceof PathTooLong) return refused("invalid_path", { path: err.path });
    if (err instanceof OverLimit) return refused("quota_exceeded", { limit: err.limit });
    throw err;
  }
}
