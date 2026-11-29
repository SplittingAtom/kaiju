import { and, eq, inArray, type SQL } from "drizzle-orm";
import type { KaijuDb, KaijuTx } from "./client.js";
import { teams, type TeamState } from "./schema/index.js";

/**
 * Which Workspace states a team walker visits (KOBE-789, spec delete-workspace §5.4, §5.14).
 * Every walker of all teams names one of these (or its own list) so a Workspace in deletion is
 * never acted on by accident; `docs/ledger/KOBE-789.md` lists each walker and its choice.
 */

/** Work that writes to a Workspace or starts something in it: only an `active` one. */
export const WORKING_TEAM_STATES: readonly TeamState[] = ["active"];

/**
 * Reads that members and admins still see during the grace period (the switcher, site views and
 * totals), and the few writes that must go on then (notices, re-sealing so a cancel loses
 * nothing). Never `deleting` or `deleted`: those are being emptied, or are a tombstone.
 */
export const VISIBLE_TEAM_STATES: readonly TeamState[] = ["active", "pending_deletion"];

/** Every state but the tombstone: security clean-ups that must reach a Workspace being deleted. */
export const LIVE_TEAM_STATES: readonly TeamState[] = ["active", "pending_deletion", "deleting"];

/** `teams.state IN (...)`, for a walker's `.where(...)`. */
export function teamStateIn(states: readonly TeamState[]): SQL {
  if (states.length === 0) throw new Error("teamStateIn: name at least one state");
  return inArray(teams.state, [...states]);
}

/**
 * A Workspace's state, or null for an unknown id. With `lock`, the row is share-locked for the
 * rest of the caller's transaction, so an approval (which updates the row) waits until a change
 * that checked `active` here has committed, or wins first and the change sees the new state.
 */
export async function teamStateOf(
  db: KaijuDb | KaijuTx,
  teamId: string,
  options: { readonly lock?: boolean } = {},
): Promise<TeamState | null> {
  const query = db.select({ state: teams.state }).from(teams).where(eq(teams.id, teamId));
  const [row] = options.lock ? await query.for("share") : await query;
  return row?.state ?? null;
}

/** Of `teamIds`, the ones whose Workspace is in one of `states` (unknown ids are left out). */
export async function teamsInStates(
  db: KaijuDb | KaijuTx,
  teamIds: readonly string[],
  states: readonly TeamState[],
): Promise<Set<string>> {
  if (teamIds.length === 0) return new Set();
  const rows = await db
    .select({ id: teams.id })
    .from(teams)
    .where(and(inArray(teams.id, [...teamIds]), teamStateIn(states)));
  return new Set(rows.map((r) => r.id));
}
