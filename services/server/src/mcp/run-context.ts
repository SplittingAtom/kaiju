import { APPROVAL_MODES, type ApprovalMode, type RunStartedBy } from "@kaiju/protocol";
import { sql, withTeam, type KaijuDb } from "@kaiju/db";
import { strictestApprovalMode } from "../policy/approval-floor.js";
import { dangerousToolsFor } from "../policy/dangerous-mode.js";
import { runsStartedBy } from "../runs/started-by.js";
import type { RunPolicyContextSource } from "../sandbox-wire/types.js";
import type { McpPrincipal } from "./decide-types.js";

/**
 * The runs an MCP call might belong to (KOBE-58 review M1). Pi's MCP client cannot say which tool
 * call (or run) a `tools/call` comes from, and the `Kaiju-Thread-Id` header is the sandbox's claim:
 * a prompt-injected thread could name a sibling thread whose run has a laxer policy (a scheduled
 * run in `auto`, a broader agent allow list). So the server loads **every** active run of the
 * token's user that is leased to the token's sandbox, each with its own policy context exactly as
 * the wire's `policy.check` builds it, and the caller evaluates the call under all of them.
 */

/**
 * Active runs one sandbox may hold at once; beyond it the call is denied (fail closed). One user's
 * threads run concurrently in one sandbox (D13); 16 is well above interactive use plus schedules.
 */
export const MAX_ACTIVE_RUNS_PER_SANDBOX = 16;

export interface ActiveRunContext {
  readonly runId: string;
  readonly threadId: string;
  readonly trigger: "user" | "schedule";
  /** Who is behind the run; only when asked for ({@link loadActiveRuns}). */
  readonly startedBy?: RunStartedBy | undefined;
  /** A skill eval's run (KOBE-325): never prompts, never uses the starter's own allow rules. */
  readonly skillEval?: boolean;
  /** An agent scenario execution's run (KOBE-1032): connector writes are skipped. */
  readonly agentScenario?: boolean;
  readonly agentId: string | null;
  readonly agentVersion: number | null;
  readonly mode: ApprovalMode;
  readonly toolsAllow: string[];
  readonly toolsDeny: string[];
  /** The tools an admin's Dangerous agent may run without asking (AC1, `dangerousToolsFor`). */
  readonly dangerousTools?: readonly string[];
  readonly projectId?: string;
  /**
   * The connectors of the run's `run.start.mcp` (KOBE-451 review HIGH-1); null for a run started
   * before they were recorded (or by an older replica during a rollout).
   */
  readonly mcpConnectorIds: readonly string[] | null;
  /** The connectors turned off in the run's thread: the only check left for a null list. */
  readonly connectorsOff: readonly string[];
}

/**
 * Whether the run may use `connectorId` at all: it is in the run's `run.start.mcp` and its thread
 * doesn't have it off now. A run whose list was not recorded (from before KOBE-451, or started by
 * an older replica during a rollout) is checked against the thread's off set only.
 */
export function runHasConnector(
  run: Pick<ActiveRunContext, "mcpConnectorIds" | "connectorsOff">,
  connectorId: string,
): boolean {
  // Turning one off mid-run applies at once: the thread's off set is read with every call.
  if (run.connectorsOff.includes(connectorId)) return false;
  return run.mcpConnectorIds === null || run.mcpConnectorIds.includes(connectorId);
}

export type ActiveRuns =
  | { readonly ok: true; readonly runs: readonly ActiveRunContext[] }
  | { readonly ok: false; readonly reason: "too_many_runs" };

export async function loadActiveRuns(
  db: KaijuDb,
  runContext: RunPolicyContextSource,
  principal: McpPrincipal,
  /** KOBE-1212: also who is behind each run, which only saving shared files depends on. */
  options: { readonly startedBy?: boolean } = {},
): Promise<ActiveRuns> {
  return withTeam(db, principal.teamId, async (tx) => {
    const res = await tx.execute<{
      run_id: string;
      thread_id: string;
      trigger: "user" | "schedule";
      agent_id: string | null;
      agent_version: number | null;
      project_id: string | null;
      skill_eval: boolean;
      agent_scenario: boolean;
      mcp_connector_ids: string[] | null;
      connectors_off: string[];
    }>(sql`
      SELECT r.id AS run_id, t.id AS thread_id, r.trigger, t.agent_id, t.agent_version, t.project_id,
             t.skill_eval, t.agent_scenario_run_id IS NOT NULL AS agent_scenario,
             r.mcp_connector_ids,
             ARRAY(SELECT o.connector_id FROM thread_connectors_off o
                    WHERE o.team_id = t.team_id AND o.thread_id = t.id) AS connectors_off
        FROM runs r
        JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
        JOIN sandbox_run_leases l ON l.team_id = r.team_id AND l.run_id = r.id
       WHERE r.team_id = ${principal.teamId} AND t.team_id = ${principal.teamId}
         AND r.status IN ('running', 'waiting_approval')
         -- A compaction (KOBE-213) makes no tool calls: no MCP call is attributed to one.
         AND r.kind = 'message'
         AND t.owner_user_id = ${principal.userId}
         AND l.user_id = ${principal.userId} AND l.sandbox_id = ${principal.sandboxId}
       ORDER BY r.created_at DESC, r.id
       LIMIT ${MAX_ACTIVE_RUNS_PER_SANDBOX + 1}`);
    if (res.rows.length > MAX_ACTIVE_RUNS_PER_SANDBOX)
      return { ok: false, reason: "too_many_runs" };
    const startedBy = options.startedBy
      ? await runsStartedBy(
          tx,
          principal.teamId,
          res.rows.map((r) => r.run_id),
        )
      : undefined;
    const runs: ActiveRunContext[] = [];
    for (const row of res.rows) {
      const context = await runContext.load(tx, {
        teamId: principal.teamId,
        runId: row.run_id,
        threadId: row.thread_id,
      });
      if (!APPROVAL_MODES.includes(context.floor)) throw new Error("approval floor unavailable");
      // As the wire's policy.check: scheduled runs are auto (D32), everything clamped to the floor.
      const requested =
        row.trigger === "schedule" ? "auto" : (context.approvalMode ?? "ask-on-write");
      const projectId = context.projectId ?? row.project_id ?? undefined;
      runs.push({
        runId: row.run_id,
        threadId: row.thread_id,
        trigger: row.trigger,
        ...(startedBy ? { startedBy: startedBy.get(row.run_id) } : {}),
        ...(row.skill_eval ? { skillEval: true } : {}),
        ...(row.skill_eval && row.agent_scenario ? { agentScenario: true } : {}),
        agentId: row.agent_id,
        agentVersion: row.agent_version,
        mode: strictestApprovalMode(
          APPROVAL_MODES.includes(requested) ? requested : "ask-on-write",
          context.floor,
        ),
        toolsAllow: [...(context.toolsAllow ?? [])],
        toolsDeny: [...(context.toolsDeny ?? [])],
        ...(dangerousToolsFor(context).length > 0
          ? { dangerousTools: dangerousToolsFor(context) }
          : {}),
        ...(projectId === undefined ? {} : { projectId }),
        mcpConnectorIds: row.mcp_connector_ids,
        connectorsOff: row.connectors_off,
      });
    }
    return { ok: true, runs };
  });
}
