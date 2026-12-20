import { isTerminalRunStatus, type RunTransitionListener } from "@kaiju/protocol";
import { and, eq, siteAgents, teamAgents, withTeam, type KaijuDb } from "@kaiju/db";
import { logger } from "../../logger.js";
import { withDraft } from "./service.js";
import type { AgentLocation } from "../store.js";

/**
 * When a run ends, the agent drafts its turn held get the member edits that waited for it, and
 * open editors hear it at once (KOBE-1030, Agent builder 5.2). Best effort on the process that
 * applied the transition: the next read or write of a draft does the same, so a missed end (a
 * replica that died, a listener that failed) only delays it.
 */
export async function releaseAgentDraftsOfRun(
  db: KaijuDb,
  teamId: string,
  runId: string,
): Promise<number> {
  const held: { location: AgentLocation; id: string }[] = [];
  const team = await withTeam(db, teamId, (tx) =>
    tx
      .select({ id: teamAgents.id })
      .from(teamAgents)
      .where(and(eq(teamAgents.teamId, teamId), eq(teamAgents.builderRunId, runId))),
  );
  for (const r of team) held.push({ location: { scope: "team", teamId }, id: r.id });
  const site = await db
    .select({ id: siteAgents.id, scope: siteAgents.scope, ownerUserId: siteAgents.ownerUserId })
    .from(siteAgents)
    .where(and(eq(siteAgents.builderRunId, runId), eq(siteAgents.builderTeamId, teamId)));
  for (const r of site)
    held.push({
      location:
        r.scope === "gallery" || r.ownerUserId === null
          ? { scope: "gallery" }
          : { scope: "personal", ownerUserId: r.ownerUserId },
      id: r.id,
    });
  // withDraft reads the run, sees it ended and releases the draft before running this no-op.
  for (const h of held)
    await withDraft(db, h.location, h.id, async (_tx, agent) => ({ ok: true, agent }));
  return held.length;
}

/** The run transition listener (`startup/process-jobs.ts`). Never throws. */
export function agentDraftTurnListener(db: KaijuDb): RunTransitionListener {
  return (transition) => {
    if (!isTerminalRunStatus(transition.to)) return;
    const { team_id: teamId, run_id: runId } = transition.run;
    releaseAgentDraftsOfRun(db, teamId, runId).catch((err: unknown) =>
      logger.warn({ err, run_id: runId }, "agent drafts: held edits not applied at the run's end"),
    );
  };
}
