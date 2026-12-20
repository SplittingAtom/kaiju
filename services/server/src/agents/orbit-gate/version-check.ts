import type { KaijuDb } from "@kaiju/db";
import type { BackgroundTasks } from "../../background.js";
import type { TeamRef } from "../../sandbox/manifests.js";
import { startEval, type GateOutcome } from "../eval/gate.js";
import type { EvalRunner } from "../eval/service.js";
import type { ToolManifest } from "../manifest.js";
import type { AgentLocation, AgentRecord } from "../store.js";
import { getVersion } from "../versions.js";
import { cleared, versionChecks } from "./checks.js";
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
