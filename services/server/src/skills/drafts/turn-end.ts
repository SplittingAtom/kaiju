import { isTerminalRunStatus, type RunTransitionListener } from "@kaiju/protocol";
import { withTeam, type KaijuDb } from "@kaiju/db";
import { logger } from "../../logger.js";
import { releaseEndedTurn } from "./queued-edits.js";
import { draftsHeldBy } from "./records.js";
import { renameTo } from "./service.js";

/**
 * When a run ends, the drafts its agent turn held get the builder edits that waited for it, and
 * open editors hear it at once (KOBE-961, SB-10). Best effort on the process that applied the
 * transition: the next read or write of a draft does the same, so a missed end (a replica that
 * died, a listener that failed) only delays it.
 */
export async function releaseDraftsOfRun(db: KaijuDb, teamId: string, runId: string) {
  await withTeam(db, teamId, async (tx) => {
    for (const draft of await draftsHeldBy(tx, teamId, runId))
      await releaseEndedTurn(tx, draft, renameTo);
  });
}

/** The run transition listener (`startup/process-jobs.ts`). Never throws. */
export function draftTurnListener(db: KaijuDb): RunTransitionListener {
  return (transition) => {
    if (!isTerminalRunStatus(transition.to)) return;
    const { team_id: teamId, run_id: runId } = transition.run;
    releaseDraftsOfRun(db, teamId, runId).catch((err: unknown) =>
      logger.warn({ err, run_id: runId }, "skill drafts: held edits not applied at the run's end"),
    );
  };
}
