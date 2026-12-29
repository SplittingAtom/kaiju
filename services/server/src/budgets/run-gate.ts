import { exhaustedLine, loadMemberBudgetLines } from "@kaiju/db";
import type { RunBudgetGate } from "../runs/seams.js";

/**
 * D30 "new runs are blocked" (KOBE-42): a member may start a run only while no budget that applies
 * to them (site, team, their own) is used up. Read in the run-start transaction (the team's RLS
 * context), from the same daily spend counters the model gateway's call gate reads.
 */
export const DB_RUN_BUDGET_GATE: RunBudgetGate = {
  async allowsNewRun(tx, { teamId, userId }) {
    // The eval cap is not read: it applies to skill evals' calls only, never to a run's start.
    const { lines } = await loadMemberBudgetLines(tx, teamId, userId);
    return exhaustedLine(lines) === undefined;
  },
};
