import type { TeamState } from "@kaiju/db";

/**
 * A Workspace that is not `active` refuses changes (KOBE-789, spec delete-workspace §5.4): during
 * the grace period (`pending_deletion`) it is read-only, not hidden; members read threads, files,
 * projects and memories and download their export. Once `deleting` (or `deleted`) nothing is
 * served from it. One code for every refusal, so clients need one branch.
 */
export const WORKSPACE_PENDING_DELETION = {
  code: "workspace_pending_deletion",
  status: 409,
} as const;

/** The refusal's body; the message says what still works. */
export function workspaceNotActiveBody(state: TeamState | null) {
  return {
    code: WORKSPACE_PENDING_DELETION.code,
    message:
      state === "pending_deletion"
        ? "This workspace is scheduled for deletion and is read-only. You can still read it and download your export."
        : "This workspace is being deleted.",
    state,
  } as const;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Changes a member may still make in a Workspace pending deletion, by method and full path: the
 * export of Workspace memories (a POST because it writes an audit row) and marking notifications
 * read (the deletion notices themselves arrive there). Everything else that is not a read is
 * refused. Keep this list short: each entry is a write to a read-only Workspace.
 */
export const PENDING_DELETION_WRITES: readonly {
  readonly method: string;
  readonly path: RegExp;
}[] = [
  { method: "POST", path: /^\/v1\/memory\/semantic\/export$/ },
  { method: "POST", path: /^\/v1\/notifications\/read$/ },
];

/** Whether a request may go on in a Workspace in `state` (null: the team row is gone). */
export function workspaceAllows(state: TeamState | null, method: string, path: string): boolean {
  if (state === "active") return true;
  if (state !== "pending_deletion") return false;
  if (SAFE_METHODS.has(method)) return true;
  return PENDING_DELETION_WRITES.some((w) => w.method === method && w.path.test(path));
}
