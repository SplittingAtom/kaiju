import {
  and,
  asc,
  eq,
  siteAgentVersionChecks,
  teamAgentVersionChecks,
  type AgentVersionCheckBasis,
  type AgentVersionCheckStatus,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import { inLocation, type AgentLocation } from "../store.js";

/**
 * The Orbit check of each published agent version (KOBE-1033, Agent builder 5.9 "Version
 * checks"): written in the publish's own transaction, never changed. A later Orbit run of a
 * version for an assignment appends a `passed` row (basis `assign`); an adopted copy carries its
 * source's check. Team agents' checks are in the team table, personal and gallery ones site-wide.
 */

export interface CheckInput {
  readonly status: AgentVersionCheckStatus;
  readonly basis?: AgentVersionCheckBasis;
  readonly evalId?: string | null;
  readonly evalTeamId?: string | null;
  readonly score?: number | null;
  readonly minScore?: number | null;
  readonly widened?: boolean;
  readonly summary?: Record<string, unknown>;
  readonly overrideBy?: string | null;
  readonly overrideReason?: string | null;
  readonly createdBy: string | null;
}

export interface VersionCheck {
  readonly version: number;
  readonly status: AgentVersionCheckStatus;
  readonly basis: AgentVersionCheckBasis;
  readonly evalId: string | null;
  readonly score: number | null;
  readonly minScore: number | null;
  readonly widened: boolean;
  readonly summary: Record<string, unknown>;
  readonly overrideBy: string | null;
  readonly overrideReason: string | null;
  readonly createdAt: Date;
}

const values = (input: CheckInput) => ({
  status: input.status,
  basis: input.basis ?? "publish",
  evalId: input.evalId ?? null,
  evalTeamId: input.evalTeamId ?? null,
  score: input.score ?? null,
  minScore: input.minScore ?? null,
  widened: input.widened ?? false,
  summary: input.summary ?? {},
  overrideBy: input.overrideBy ?? null,
  overrideReason: input.overrideReason ?? null,
  createdBy: input.createdBy,
});

/** Writes a version's check in the caller's transaction (the location's). */
export async function insertVersionCheck(
  tx: KaijuTx,
  location: AgentLocation,
  agentId: string,
  version: number,
  input: CheckInput,
): Promise<void> {
  if (location.scope === "team") {
    await tx
      .insert(teamAgentVersionChecks)
      .values({ teamId: location.teamId, agentId, version, ...values(input) });
  } else {
    await tx.insert(siteAgentVersionChecks).values({ agentId, version, ...values(input) });
  }
}

const COLUMNS = (t: typeof teamAgentVersionChecks | typeof siteAgentVersionChecks) => ({
  version: t.version,
  status: t.status,
  basis: t.basis,
  evalId: t.evalId,
  score: t.score,
  minScore: t.minScore,
  widened: t.widened,
  summary: t.summary,
  overrideBy: t.overrideBy,
  overrideReason: t.overrideReason,
  createdAt: t.createdAt,
});

/** Every check of the agent's versions, oldest first, in the caller's transaction. */
export function versionChecksIn(
  tx: KaijuTx,
  location: AgentLocation,
  agentId: string,
  version?: number,
): Promise<VersionCheck[]> {
  if (location.scope === "team") {
    const t = teamAgentVersionChecks;
    return tx
      .select(COLUMNS(t))
      .from(t)
      .where(
        and(
          eq(t.teamId, location.teamId),
          eq(t.agentId, agentId),
          version === undefined ? undefined : eq(t.version, version),
        ),
      )
      .orderBy(asc(t.createdAt));
  }
  const t = siteAgentVersionChecks;
  return tx
    .select(COLUMNS(t))
    .from(t)
    .where(and(eq(t.agentId, agentId), version === undefined ? undefined : eq(t.version, version)))
    .orderBy(asc(t.createdAt));
}

/** The agent's checks by version: the publish check first, then any later assignment pass. */
export async function versionChecks(
  db: KaijuDb,
  location: AgentLocation,
  agentId: string,
): Promise<ReadonlyMap<number, readonly VersionCheck[]>> {
  const rows = await inLocation(db, location, (tx) => versionChecksIn(tx, location, agentId));
  const map = new Map<number, VersionCheck[]>();
  for (const row of rows) map.set(row.version, [...(map.get(row.version) ?? []), row]);
  return map;
}

/**
 * Whether a version may be assigned under today's minimum (5.9 Assignment): a Site admin's
 * override, or a pass whose score still reaches the minimum.
 */
export function cleared(checks: readonly VersionCheck[], minScore: number): boolean {
  return checks.some(
    (c) =>
      c.status === "overridden" ||
      (c.status === "passed" && c.score !== null && c.score >= minScore),
  );
}

/** What the API says about a version's checks: the deciding one (cleared, else the publish one). */
export function checkView(checks: readonly VersionCheck[] | undefined, minScore: number) {
  if (!checks || checks.length === 0) return null;
  const deciding =
    checks.findLast((c) => cleared([c], minScore)) ??
    checks.find((c) => c.basis !== "assign") ??
    checks[0];
  if (!deciding) return null;
  return {
    status: deciding.status,
    basis: deciding.basis,
    evalId: deciding.evalId,
    score: deciding.score,
    minScore: deciding.minScore,
    widened: deciding.widened,
    // Under today's minimum: what Assign needs (5.9).
    clearedNow: cleared(checks, minScore),
    overrideReason: deciding.overrideReason,
    at: deciding.createdAt.toISOString(),
  };
}
