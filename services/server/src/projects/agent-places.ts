import { withTeam, sql, type KaijuDb, type KaijuTx } from "@kaiju/db";
import type { SharedFilesPlace } from "@kaiju/protocol";
import type { WorkspaceOwner } from "../workspace-sync/keys.js";
import { loadAccess } from "./access.js";
import { foldersOfThread } from "./attached-folders.js";

/**
 * Where a running agent may save shared files (KOBE-1211, Shared Folders SV4, AT6): the folders
 * attached to its own conversation, and the conversation's project when that saves directly. The
 * member's right to edit decides, as for their own saves. Asked twice: before the approval, and in
 * the save's own transactions once it is granted (`SaveRequest.check`).
 */
export interface AgentRun {
  readonly owner: WorkspaceOwner;
  readonly threadId: string;
  readonly runId: string;
}

export type PlaceRefusal =
  | "run_ended"
  /** Not attached, unknown, or not the member's to see: one answer, so it tells nothing. */
  | "not_attached"
  | "archived"
  | "read_only"
  /** The conversation's project, which reviews changes. */
  | "review_mode";

export type AgentPlace =
  | { readonly ok: true; readonly place: SharedFilesPlace }
  | { readonly ok: false; readonly refusal: PlaceRefusal };

const no = (refusal: PlaceRefusal): AgentPlace => ({ ok: false, refusal });

/** The conversation's project id (null: none) while the run is the member's and active. */
async function activeRun(tx: KaijuTx, run: AgentRun): Promise<string | null | undefined> {
  const { teamId, userId } = run.owner;
  const res = await tx.execute<{ project_id: string | null }>(sql`
    SELECT t.project_id FROM runs r
      JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
     WHERE r.team_id = ${teamId} AND r.id = ${run.runId} AND r.thread_id = ${run.threadId}
       AND r.kind = 'message' AND r.status IN ('running', 'waiting_approval')
       AND t.owner_user_id = ${userId}`);
  return res.rows[0]?.project_id;
}

/** The place the run may save to, found by its folder in the sandbox. */
export async function agentPlace(tx: KaijuTx, run: AgentRun, slug: string): Promise<AgentPlace> {
  const projectId = await activeRun(tx, run);
  if (projectId === undefined) return no("run_ended");
  const { teamId } = run.owner;
  const attached = (await foldersOfThread(tx, teamId, run.threadId)).find(
    ({ folder }) => folder.slug === slug,
  );
  const id = attached?.folder.id ?? projectId;
  if (id === null) return no("not_attached");
  const access = await loadAccess(tx, run.owner, id);
  if (access?.project.slug !== slug) return no("not_attached");
  const { project } = access;
  if (project.archivedAt !== null) return no("archived");
  if (!access.can.edit) return no("read_only");
  if (access.saveMode !== "direct") return no("review_mode");
  const kind = attached === undefined ? "project" : "folder";
  return { ok: true, place: { kind, id, slug, name: project.name } };
}

export const findAgentPlace = (db: KaijuDb, run: AgentRun, slug: string): Promise<AgentPlace> =>
  withTeam(db, run.owner.teamId, (tx) => agentPlace(tx, run, slug));
