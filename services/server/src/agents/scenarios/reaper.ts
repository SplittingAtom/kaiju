import { sql, teams, teamStateIn, withTeam, WORKING_TEAM_STATES, type KaijuDb } from "@kaiju/db";
import type { Logger } from "pino";
import type { ServerRunOrchestrator } from "../../runs/orchestrator.js";
import type { SandboxProvider } from "../../sandbox/provider.js";
import { SKILL_EVAL_HEARTBEAT_TIMEOUT_MS } from "../../skills/evals/reaper.js";
import { errorAttempt } from "./runner.js";
import { closeScenarioRun, recordScenario } from "./runs-store.js";

// The scenario reaper (KOBE-1032), run in the skill eval reaper's job (one replica at a time): it
// (1) cancels the open runs of requesters who are no longer active members of the team (the runner
// never starts them, so they would hold the team's open-run slots), and (2) ends executions whose
// heartbeat stopped (their replica died): the run is stopped, the sandbox deleted and the execution
// recorded as an error (scenarios have no retries; the member reruns). The skill eval reaper's
// claim sweep keeps a running scenario's sandbox and deletes the rest.

export interface ScenarioReaperDeps {
  readonly db: KaijuDb;
  readonly provider: Pick<SandboxProvider, "deleteEvalSandbox">;
  readonly runs: Pick<ServerRunOrchestrator, "cancel">;
  readonly log: Pick<Logger, "warn" | "info">;
  readonly heartbeatTimeoutMs?: number;
}

export async function reapAgentScenarios(
  deps: ScenarioReaperDeps,
): Promise<{ departed: number; executions: number }> {
  const all = await deps.db
    .select({ id: teams.id, slug: teams.slug })
    .from(teams)
    .where(teamStateIn(WORKING_TEAM_STATES));
  const timeout = (deps.heartbeatTimeoutMs ?? SKILL_EVAL_HEARTBEAT_TIMEOUT_MS) / 1000;
  let departed = 0;
  let executions = 0;
  for (const team of all) {
    try {
      departed += await withTeam(deps.db, team.id, async (tx) => {
        const gone = await tx.execute<{ id: string }>(sql`
          SELECT r.id FROM agent_scenario_runs r
           WHERE r.team_id = ${team.id} AND r.status IN ('queued', 'running')
             AND NOT EXISTS (
               SELECT 1 FROM team_members m JOIN users u ON u.id = m.user_id
                WHERE m.team_id = r.team_id AND m.user_id = r.requested_by
                  AND u.deactivated_at IS NULL)`);
        let n = 0;
        for (const r of gone.rows) {
          if (await closeScenarioRun(tx, team.id, r.id, "cancelled", null)) n += 1;
        }
        return n;
      });
      const silent = await withTeam(deps.db, team.id, (tx) =>
        tx.execute<{
          scenario_run_id: string;
          scenario_id: string;
          side: "draft" | "version";
          thread_id: string;
          run_id: string | null;
          requested_by: string;
        }>(sql`
          SELECT x.scenario_run_id, x.scenario_id, x.side, x.thread_id, x.run_id, r.requested_by
            FROM agent_scenario_results x
            JOIN agent_scenario_runs r ON r.team_id = x.team_id AND r.id = x.scenario_run_id
           WHERE x.team_id = ${team.id} AND x.state IN ('starting', 'running', 'collecting')
             AND x.thread_id IS NOT NULL
             AND x.updated_at < now() - make_interval(secs => ${timeout})`),
      );
      for (const row of silent.rows) {
        if (row.run_id) {
          await deps.runs
            .cancel(
              {
                user_id: row.requested_by,
                team_id: team.id,
                site_role: "user",
                team_role: "member",
              },
              row.run_id,
            )
            .catch((err: unknown) =>
              deps.log.warn({ err, run_id: row.run_id }, "scenario reaper: stopping a run failed"),
            );
        }
        await deps.provider.deleteEvalSandbox(team, row.thread_id).catch(() => false);
        const recorded = await recordScenario(
          deps.db,
          {
            teamId: team.id,
            scenarioRunId: row.scenario_run_id,
            scenarioId: row.scenario_id,
            side: row.side,
            threadId: row.thread_id,
          },
          errorAttempt(row.run_id),
        );
        if (recorded !== "stale") executions += 1;
      }
    } catch (err) {
      deps.log.warn({ err, team_id: team.id }, "scenario reaper: a team failed");
    }
  }
  if (departed + executions > 0)
    deps.log.info({ departed, executions }, "scenario reaper cleaned up");
  return { departed, executions };
}
