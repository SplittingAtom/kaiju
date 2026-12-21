import type { KaijuDb } from "@kaiju/db";
import type { BackgroundTasks } from "../../background.js";
import type { TeamRef } from "../../sandbox/manifests.js";
import { estimateFor, startEval, type GateOutcome } from "../eval/gate.js";
import type { OrbitEstimate } from "../eval/estimate.js";
import type { EvalRunner } from "../eval/service.js";
import type { ToolManifest } from "../manifest.js";
import type { AgentLocation, AgentRecord } from "../store.js";
import { getVersion } from "../versions.js";
import { cleared, insertVersionCheck, versionChecks } from "./checks.js";
import { recordAudit } from "../../audit/record.js";
import { auditTeam, inLocation } from "../store.js";
import { readPublishMinOrbitScore } from "./min-score.js";

/**
 * Run Orbit on vN (KOBE-1033, Agent builder 5.9 Assignment): an existing version that does not
 * clear today's minimum is evaluated as it was published (its frozen definition and tool
 * manifest). A pass appends the version's check with basis `assign` (`EvalRunner`); nothing is
 * published. `cleared` when the version already clears the minimum.
 */
export async function startVersionCheck(input: {
  readonly db: KaijuDb;
  readonly runner: EvalRunner | undefined;
  readonly background: BackgroundTasks;
  readonly team: TeamRef;
  readonly userId: string;
  readonly agent: AgentRecord;
  readonly location: AgentLocation;
  readonly version: number;
  /** The member confirmed the run's estimate (KOBE-1038, AB-20). */
  readonly confirmed?: boolean;
}): Promise<GateOutcome | { readonly kind: "cleared" }> {
  const { db, location, agent, version } = input;
  const record = await getVersion(db, location, agent.id, version);
  if (!record) return { kind: "publish_error", error: "version_not_found" };
  const minScore = await readPublishMinOrbitScore(db);
  const checks = (await versionChecks(db, location, agent.id)).get(version) ?? [];
  if (cleared(checks, minScore)) return { kind: "cleared" };
  return startEval(
    input,
    input.team,
    { definition: record.definition, widened: false },
    record.toolManifest as ToolManifest,
    { requestedFor: "assign", minScore, threshold: 1, checksVersion: version },
  );
}

/**
 * What "Run Orbit on vN (≈ $X)" shows before the member confirms (KOBE-1038, AB-20): whether the
 * version already clears today's minimum, and the estimate of a run of it in `team`.
 */
export async function versionCheckEstimate(input: {
  readonly db: KaijuDb;
  readonly runner: EvalRunner | undefined;
  readonly team: TeamRef;
  readonly userId: string;
  readonly agent: AgentRecord;
  readonly location: AgentLocation;
  readonly version: number;
}): Promise<
  | {
      readonly version: number;
      readonly cleared: boolean;
      readonly available: boolean;
      readonly minimumScore: number;
      readonly estimate: OrbitEstimate | null;
    }
  | "version_not_found"
> {
  const { db, location, agent, version } = input;
  const record = await getVersion(db, location, agent.id, version);
  if (!record) return "version_not_found";
  const minimumScore = await readPublishMinOrbitScore(db);
  const checks = (await versionChecks(db, location, agent.id)).get(version) ?? [];
  const done = cleared(checks, minimumScore);
  const available = input.runner?.available === true;
  return {
    version,
    cleared: done,
    available,
    minimumScore,
    estimate: done || !available ? null : await estimateFor(input, record.definition),
  };
}

/**
 * A Site admin's override of an existing version (Chris 2026-12-20): appends an `overridden`
 * check (basis `assign`) with the reason, audited as `agent.orbit.overridden`, so the version may
 * be assigned, proposed, approved or adopted where it could not pass Orbit.
 */
export async function overrideVersion(
  db: KaijuDb,
  input: {
    readonly location: AgentLocation;
    readonly agent: AgentRecord;
    readonly version: number;
    readonly userId: string;
    readonly reason: string;
  },
): Promise<{ readonly status: "overridden"; readonly version: number } | "version_not_found"> {
  const { location, agent, version } = input;
  const record = await getVersion(db, location, agent.id, version);
  if (!record) return "version_not_found";
  const minScore = await readPublishMinOrbitScore(db);
  await inLocation(db, location, async (tx) => {
    await insertVersionCheck(tx, location, agent.id, version, {
      status: "overridden",
      basis: "assign",
      minScore,
      overrideBy: input.userId,
      overrideReason: input.reason,
      createdBy: input.userId,
    });
    await recordAudit(tx, {
      action: "agent.orbit.overridden",
      teamId: auditTeam(location),
      target: {
        agentId: agent.id,
        scope: location.scope,
        slug: agent.slug,
        version,
        evalId: null,
        score: null,
        minimum: minScore,
        overrideReason: input.reason,
      },
    });
  });
  return { status: "overridden", version };
}
