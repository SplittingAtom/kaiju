import { sql, type KaijuTx, type TeamRole, type TeamState } from "@kaiju/db";
import {
  SEMANTIC_MEMORY_BLOCK_MAX_BYTES,
  SEMANTIC_MEMORY_BLOCK_MIN_BYTES,
  type SiteGrant,
} from "@kaiju/protocol";
import { workspaceNotActiveBody } from "../../authz/workspace-state.js";
import { siteMemoryAllows, teamMemoryAllows, type SiteRole } from "../../authz/permissions.js";
import { OPERATION_LIMITS, admitOperation } from "../../operation-limits.js";
import type { RateLimitDb, RateLimitVerdict } from "../../rate-limit.js";

/**
 * Who may ask the Memory Workbench preview what (KOBE-957, spec docs/specs/memory-workbench.md
 * MW-7, MW-13, MW-16, MW-D2), enforced inside the engine itself so no route or admin tool can skip
 * it: the per-member rate limit, membership of the Workspace, and the curator check for shared
 * views. The routes add the level's own rule (a Workspace console needs a Workspace curator, a
 * Site console a Site curator).
 */

/** The viewer as the engine checks them: their Site role and grants come from the request. */
export interface PreviewViewer {
  readonly userId: string;
  readonly siteRole: SiteRole;
  readonly grants: readonly SiteGrant[];
}

export type PreviewErrorCode =
  | "invalid_prompt"
  | "invalid_budget"
  | "not_a_member"
  | "not_allowed"
  | "rate_limited"
  | "agent_not_found"
  | "member_not_found"
  | "project_not_found"
  | "message_not_found"
  | "workspace_pending_deletion";

export class PreviewError extends Error {
  constructor(
    readonly code: PreviewErrorCode,
    message: string,
    /** For `rate_limited`: whole seconds until the window ends. */
    readonly retryAfterSeconds?: number,
    /** For `workspace_pending_deletion`: the Workspace's state (null: the row is gone). */
    readonly workspaceState?: TeamState | null,
  ) {
    super(message);
    this.name = "PreviewError";
  }
}

/** Longest prompt accepted (the query uses its first 4,000 characters, the trigram 500). */
export const PREVIEW_PROMPT_MAX_CHARS = 20_000;

export function checkInput(input: { readonly prompt: string; readonly budgetKib?: number }): void {
  if (input.prompt.trim() === "" || input.prompt.length > PREVIEW_PROMPT_MAX_CHARS)
    throw new PreviewError("invalid_prompt", "Type a prompt of at most 20,000 characters.");
  const kib = input.budgetKib;
  if (
    kib !== undefined &&
    (!Number.isInteger(kib) ||
      kib * 1024 < SEMANTIC_MEMORY_BLOCK_MIN_BYTES ||
      kib * 1024 > SEMANTIC_MEMORY_BLOCK_MAX_BYTES)
  )
    throw new PreviewError("invalid_budget", "The budget is a whole number from 4 to 16 KiB.");
}

/**
 * Counts one preview against the member's limit (MW-D2: 20 a minute, across Workspaces, levels
 * and admin tools). The engine calls {@link chargePreview}; exported for its own test.
 */
export function admitMemoryPreview(
  db: RateLimitDb,
  userId: string,
  now?: number,
): Promise<RateLimitVerdict> {
  return admitOperation(db, OPERATION_LIMITS.memoryPreview, userId, now);
}

/** Counts the preview, or throws `rate_limited` (answered 429 with `Retry-After`). */
export async function chargePreview(db: RateLimitDb, userId: string): Promise<void> {
  const verdict = await admitMemoryPreview(db, userId);
  if (!verdict.allowed)
    throw new PreviewError(
      "rate_limited",
      OPERATION_LIMITS.memoryPreview.message,
      verdict.retryAfterSeconds,
    );
}

/** A Site admin (or the Owner) or a Site memory steward (MW-13, Site level). */
export const curatesSite = (viewer: PreviewViewer): boolean =>
  siteMemoryAllows({ siteRole: viewer.siteRole, grants: viewer.grants }, "site.memory.curate");

/**
 * The viewer's Workspace role and active steward row, read in the Workspace's transaction (so a
 * removal or a revoked grant counts at once); undefined for a non-member.
 */
async function readMembership(
  tx: KaijuTx,
  teamId: string,
  userId: string,
): Promise<
  { readonly role: TeamRole; readonly steward: boolean; readonly state: TeamState } | undefined
> {
  const res = await tx.execute<{ role: TeamRole; steward: boolean; state: TeamState }>(sql`
    SELECT m.role, t.state,
           EXISTS (SELECT 1 FROM memory_stewards s JOIN users u ON u.id = s.user_id
                    WHERE s.team_id = ${teamId} AND s.user_id = ${userId}
                      AND u.deactivated_at IS NULL) AS steward
      FROM team_members m JOIN teams t ON t.id = m.team_id
     WHERE m.team_id = ${teamId} AND m.user_id = ${userId}`);
  const row = res.rows[0];
  return row ? { role: row.role, steward: row.steward === true, state: row.state } : undefined;
}

/**
 * Refuses a viewer who is not a member of the Workspace (MW-16: no new cross-Workspace read, Site
 * curators included), and a shared view (all members, or a member) unless the viewer curates
 * memory there: a Team admin or Workspace memory steward (MW-13, Workspace level), or a Site admin
 * or Site memory steward who is a member (MW-13 and MW-16, Site level). A plain member previews
 * their own view only (My memory).
 */
export async function assertMayPreview(
  tx: KaijuTx,
  teamId: string,
  viewer: PreviewViewer,
  shared: boolean,
): Promise<void> {
  const membership = await readMembership(tx, teamId, viewer.userId);
  if (!membership)
    throw new PreviewError("not_a_member", "You are not a member of this Workspace.");
  // Only an active Workspace is previewed (KOBE-1095): the Site console names one by id, so it
  // does not pass through `requireTeam`'s state check. Checked after membership, so a non-member
  // learns nothing about the Workspace's state.
  if (membership.state !== "active")
    throw new PreviewError(
      "workspace_pending_deletion",
      workspaceNotActiveBody(membership.state).message,
      undefined,
      membership.state,
    );
  if (!shared) return;
  const teamCurator = teamMemoryAllows(
    { role: membership.role, memorySteward: membership.steward },
    "team.memory.curate",
  );
  if (!teamCurator && !curatesSite(viewer))
    throw new PreviewError(
      "not_allowed",
      "Only Workspace admins, memory stewards and Site memory curators see shared views; open My memory for your own.",
    );
}
