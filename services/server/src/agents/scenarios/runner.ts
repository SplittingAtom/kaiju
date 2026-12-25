import { fireAndLog } from "../../async-util.js";
import {
  sql,
  teams,
  teamStateIn,
  withTeam,
  WORKING_TEAM_STATES,
  AGENT_SCENARIO_REASON_MAX,
  AGENT_SCENARIO_REPLY_MAX_BYTES,
  AGENT_SCENARIO_TOOL_CALLS_MAX,
  type AgentScenarioToolCall,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import type { ActorContext } from "@kaiju/protocol";
import type { Logger } from "pino";
import type { ServerRunOrchestrator } from "../../runs/orchestrator.js";
import type { SandboxProvider } from "../../sandbox/provider.js";
import { liveConnection } from "../../sandbox-wire/commands.js";
import type { SandboxTarget } from "../../sandbox-wire/types.js";
import { messageText } from "../../threads/messages.js";
import { BUDGET_FAILURES, REFUSED_BLOCK, evalBudgetBlock } from "../../skills/evals/budget.js";
import type { SkillEvalJudge } from "../../skills/evals/judge.js";
import { siteEvalLimits } from "../../skills/evals/runner.js";
import {
  claimNextScenario,
  closeScenarioRun,
  hasQueuedScenario,
  markScenario,
  recordScenario,
  scenarioHeartbeat,
  scenarioRunOpen,
  type ClaimedScenario,
  type ScenarioAttempt,
} from "./runs-store.js";

// The scenario runner (KOBE-1032, spec agent-builder 5.7, 11 choice 8): like the skill eval runner
// (`skills/evals/runner.ts`), every server replica sweeps the teams with queued executions, claims
// what the team's eval cap allows and runs each execution unattended in its own ephemeral eval
// sandbox: the scenario's prompt is sent as an ordinary run of the execution's thread in auto mode
// (anything that would ask is denied, and connector writes are skipped), the run is awaited
// (wall clock, cancel, turns), the reply is graded by the judge when the scenario has an expected
// behaviour, and the result (reply excerpt, tool calls with their outcomes, verdict, tokens,
// cost, and the draft revision or version the run really started on) is recorded. The sandbox is
// deleted on every path; a replica that dies leaves it to the reaper. No retries.

export interface ScenarioRunnerTuning {
  readonly podWaitMs: number;
  readonly connectWaitMs: number;
  readonly pollMs: number;
  readonly shutdownGraceMs: number;
  readonly heartbeatMs: number;
  readonly maxActive: number;
  /** Model turns after which an execution is stopped (it is recorded as failed). */
  readonly maxTurns: number;
}

/** The timer sweep's pass lease (KOBE-1089): one replica walks the Workspaces per interval. */
export const AGENT_SCENARIO_SWEEP_LEASE_KEY = "agent_scenario.sweep.last_pass_at";

export const SCENARIO_RUNNER_TUNING: ScenarioRunnerTuning = {
  podWaitMs: 3 * 60_000,
  connectWaitMs: 3 * 60_000,
  pollMs: 1_000,
  shutdownGraceMs: 5 * 60_000,
  heartbeatMs: 15_000,
  maxActive: 16,
  maxTurns: 20,
};

export interface ScenarioRunnerOptions {
  readonly db: KaijuDb;
  readonly runs: Pick<ServerRunOrchestrator, "submitMessage" | "cancel">;
  readonly provider: Pick<SandboxProvider, "createEvalSandbox" | "deleteEvalSandbox">;
  /** The chart's `sandbox.skillEval.maxConcurrentPerTeam` (the eval quota's size). */
  readonly maxConcurrentPerTeam: number;
  readonly log: Pick<Logger, "info" | "warn" | "error">;
  /** The skill eval judge; absent: expected behaviours get no verdict. */
  readonly judge?: SkillEvalJudge;
  readonly tuning?: Partial<ScenarioRunnerTuning>;
  readonly staleConnectionMs?: number;
}

class Abort extends Error {
  constructor(readonly reason: "cancelled" | "start" | "shutdown" | "budget") {
    super(reason);
  }
}

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref());

const actorOf = (teamId: string, userId: string): ActorContext => ({
  user_id: userId,
  team_id: teamId,
  site_role: "user",
  team_role: "member",
});

/** At most `max` UTF-8 bytes of `text`, cut at a character boundary. */
export function excerpt(text: string, max = AGENT_SCENARIO_REPLY_MAX_BYTES): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= max) return text;
  let cut = bytes.subarray(0, max).toString("utf8");
  // A cut multi-byte character decodes to U+FFFD: drop it.
  while (cut.endsWith("�")) cut = cut.slice(0, -1);
  while (Buffer.byteLength(cut, "utf8") > max) cut = cut.slice(0, -1);
  return cut;
}

export class AgentScenarioRunner {
  readonly #o: ScenarioRunnerOptions;
  readonly #t: ScenarioRunnerTuning;
  readonly #running = new Map<string, Promise<void>>();
  #closed = false;
  #sweeping: Promise<number> | undefined;

  constructor(options: ScenarioRunnerOptions) {
    this.#o = options;
    this.#t = { ...SCENARIO_RUNNER_TUNING, ...options.tuning };
  }

  get active(): number {
    return this.#running.size;
  }

  /** This replica could start an execution now (the timer's leased sweep, KOBE-1089). */
  get canStart(): boolean {
    return !this.#closed && this.#running.size < this.#t.maxActive;
  }

  sweep(): Promise<number> {
    if (this.#closed) return Promise.resolve(0);
    this.#sweeping ??= this.#sweep().finally(() => {
      this.#sweeping = undefined;
    });
    return this.#sweeping;
  }

  async idle(): Promise<void> {
    while (this.#running.size > 0) await Promise.allSettled([...this.#running.values()]);
  }

  close(): void {
    this.#closed = true;
  }

  async shutdown(timeoutMs: number): Promise<void> {
    this.#closed = true;
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      timer.unref();
    });
    await Promise.race([this.idle(), deadline]).finally(() => clearTimeout(timer));
  }

  async #sweep(): Promise<number> {
    const limits = await siteEvalLimits(this.#o.db);
    const cap = Math.min(limits.maxConcurrentSandboxes, this.#o.maxConcurrentPerTeam);
    const wallClockMs = limits.caseWallClockMinutes * 60_000;
    const all = await this.#o.db
      .select({ id: teams.id, slug: teams.slug })
      .from(teams)
      .where(teamStateIn(WORKING_TEAM_STATES));
    let started = 0;
    for (const team of all) {
      if (this.#running.size >= this.#t.maxActive) break;
      if (!(await hasQueuedScenario(this.#o.db, team.id).catch(() => false))) continue;
      for (;;) {
        if (this.#closed || this.#running.size >= this.#t.maxActive) return started;
        let claim: ClaimedScenario | null;
        try {
          claim = await claimNextScenario(this.#o.db, team.id, { cap, wallClockMs });
        } catch (err) {
          this.#o.log.error({ err, team_id: team.id }, "agent scenarios: claim failed");
          break;
        }
        if (!claim) break;
        started += 1;
        const key = `${claim.teamId}:${claim.threadId}`;
        const task = this.#execute(team, claim).finally(() => this.#running.delete(key));
        this.#running.set(key, task);
      }
    }
    return started;
  }

  async #execute(team: { id: string; slug: string }, claim: ClaimedScenario): Promise<void> {
    const state: { runId: string | null } = { runId: null };
    const beat = setInterval(() => {
      fireAndLog(this.#o.log, "agent scenarios: heartbeat", scenarioHeartbeat(this.#o.db, claim), {
        scenario_run_id: claim.scenarioRunId,
      });
    }, this.#t.heartbeatMs);
    beat.unref();
    let attempt: ScenarioAttempt | null;
    try {
      attempt = await this.#attempt(team, claim, state);
    } catch (err) {
      if (!(err instanceof Abort))
        this.#o.log.warn(
          { err, team_id: claim.teamId, scenario_run_id: claim.scenarioRunId },
          "agent scenarios: execution failed",
        );
      if (state.runId)
        await this.#o.runs
          .cancel(actorOf(claim.teamId, claim.userId), state.runId)
          .catch((cancelErr: unknown) =>
            this.#o.log.warn(
              { err: cancelErr, run_id: state.runId },
              "agent scenarios: stop failed",
            ),
          );
      // A cancelled or budget-stopped run, or a shutdown: nothing is recorded (the run is closed,
      // or the reaper ends the execution); any other failure is recorded as an error.
      attempt = err instanceof Abort ? null : errorAttempt(state.runId);
    } finally {
      await this.#o.provider
        .deleteEvalSandbox(team, claim.threadId)
        .catch((err: unknown) =>
          this.#o.log.warn({ err, thread_id: claim.threadId }, "agent scenarios: delete failed"),
        );
    }
    try {
      if (attempt !== null) await recordScenario(this.#o.db, claim, attempt);
    } catch (err) {
      this.#o.log.error({ err, scenario_run_id: claim.scenarioRunId }, "agent scenarios: record");
    } finally {
      clearInterval(beat);
    }
  }

  async #attempt(
    team: { id: string; slug: string },
    claim: ClaimedScenario,
    state: { runId: string | null },
  ): Promise<ScenarioAttempt> {
    if (await this.#stopIfBudget(claim, false)) throw new Abort("budget");
    const target: SandboxTarget = {
      teamId: claim.teamId,
      userId: claim.userId,
      evalThreadId: claim.threadId,
    };
    const deadline = claim.deadlineAt.getTime();
    await this.#o.provider.createEvalSandbox(
      team,
      {
        userId: claim.userId,
        threadId: claim.threadId,
        evalRunId: claim.scenarioRunId,
        shutdownAt: new Date(deadline + this.#t.shutdownGraceMs),
      },
      Math.max(1_000, Math.min(this.#t.podWaitMs, deadline - Date.now())),
    );
    await this.#waitConnected(
      target,
      claim,
      Math.min(deadline, Date.now() + this.#t.connectWaitMs),
    );
    const actor = actorOf(claim.teamId, claim.userId);
    const submitted = await this.#o.runs.submitMessage(actor, {
      thread_id: claim.threadId,
      content: claim.scenario.prompt,
      trigger: "user",
      approval_mode: "auto",
    });
    const runId = submitted.run_id;
    state.runId = runId;
    await markScenario(this.#o.db, claim, "running", runId);
    const end = await this.#waitRun(claim, runId, deadline);
    if (end !== "ended") {
      await this.#o.runs
        .cancel(actor, runId)
        .catch((err: unknown) =>
          this.#o.log.warn({ err, run_id: runId }, "agent scenarios: stopping a run failed"),
        );
      if (end === "cancelled" || end === "shutdown") {
        state.runId = null;
        throw new Abort(end);
      }
    }
    const seen = await observe(this.#o.db, claim, runId);
    if (seen.status === "budget_stopped" || BUDGET_FAILURES.has(seen.failureCode ?? "")) {
      await this.#stopIfBudget(claim, true);
      throw new Abort("budget");
    }
    const base = {
      tested: seen.tested,
      runId,
      reply: seen.answer === "" ? null : excerpt(seen.answer),
      toolCalls: seen.toolCalls,
      tokensIn: seen.tokensIn,
      tokensOut: seen.tokensOut,
      costUsd: seen.costUsd,
    };
    if (end === "timeout")
      return { ...base, outcome: "timed_out", verdict: null, verdictReason: null, judgeCostUsd: 0 };
    if (end === "over_turns" || seen.status !== "completed")
      return { ...base, outcome: "failed", verdict: null, verdictReason: null, judgeCostUsd: 0 };
    await markScenario(this.#o.db, claim, "collecting");
    const judged = await this.#judge(claim, runId, seen.answer);
    if (judged.budgetRefused) {
      await this.#stopIfBudget(claim, true);
      throw new Abort("budget");
    }
    return { ...base, outcome: "completed", ...judged.value };
  }

  /** The judge's verdict on the reply against the expected behaviour (none without one). */
  async #judge(
    claim: ClaimedScenario,
    runId: string,
    answer: string,
  ): Promise<{
    budgetRefused: boolean;
    value: Pick<ScenarioAttempt, "verdict" | "verdictReason" | "judgeCostUsd">;
  }> {
    const none = { verdict: null, verdictReason: null, judgeCostUsd: 0 };
    const expected = claim.scenario.expected;
    if (expected === null) return { budgetRefused: false, value: none };
    const service = this.#o.judge;
    if (!service || claim.judgeAlias === null)
      return {
        budgetRefused: false,
        value: {
          ...none,
          verdictReason: "No judge model is available, so this reply has no verdict.",
        },
      };
    const r = await service.judge({
      teamId: claim.teamId,
      userId: claim.userId,
      threadId: claim.threadId,
      runId,
      judgeAlias: claim.judgeAlias,
      rubric: expected,
      prompt: claim.scenario.prompt,
      answer,
      outputs: [],
    });
    const reason = (s: string | undefined) =>
      s === undefined ? null : s.slice(0, AGENT_SCENARIO_REASON_MAX);
    if (r.kind === "passed")
      return {
        budgetRefused: false,
        value: { verdict: "pass", verdictReason: reason(r.reason), judgeCostUsd: r.costUsd },
      };
    if (r.kind === "rejected")
      return {
        budgetRefused: false,
        value: { verdict: "fail", verdictReason: reason(r.reason), judgeCostUsd: r.costUsd },
      };
    return {
      budgetRefused: r.budgetRefused === true,
      value: {
        verdict: null,
        verdictReason: reason(r.detail ?? "The judge could not grade this reply."),
        judgeCostUsd: r.costUsd,
      },
    };
  }

  /** Ends the run `budget_stopped` when the member's budget or the team eval cap is used up. */
  async #stopIfBudget(claim: ClaimedScenario, refused: boolean): Promise<boolean> {
    try {
      const block =
        (await evalBudgetBlock(this.#o.db, claim.teamId, claim.userId, { inFlight: refused })) ??
        (refused ? REFUSED_BLOCK : null);
      if (!block) return false;
      await withTeam(this.#o.db, claim.teamId, (tx) =>
        closeScenarioRun(tx, claim.teamId, claim.scenarioRunId, "budget_stopped", block),
      );
      return true;
    } catch (err) {
      this.#o.log.warn({ err, scenario_run_id: claim.scenarioRunId }, "agent scenarios: budget");
      return false;
    }
  }

  async #waitConnected(target: SandboxTarget, claim: ClaimedScenario, until: number) {
    const stale = this.#o.staleConnectionMs ?? 45_000;
    for (;;) {
      const live = await withTeam(this.#o.db, target.teamId, (tx) =>
        liveConnection(tx, target, stale),
      );
      if (live) return;
      if (this.#closed) throw new Abort("shutdown");
      if (!(await scenarioRunOpen(this.#o.db, claim.teamId, claim.scenarioRunId)))
        throw new Abort("cancelled");
      if (Date.now() >= until) throw new Error("the execution's sandbox did not connect in time");
      await delay(this.#t.pollMs);
    }
  }

  async #waitRun(
    claim: ClaimedScenario,
    runId: string,
    deadline: number,
  ): Promise<"ended" | "timeout" | "cancelled" | "over_turns" | "shutdown"> {
    for (;;) {
      if (this.#closed) return "shutdown";
      const state = await withTeam(this.#o.db, claim.teamId, (tx) =>
        runState(tx, claim.teamId, runId),
      );
      if (state.ended) return "ended";
      if (state.turns > this.#t.maxTurns) return "over_turns";
      if (Date.now() >= deadline) return "timeout";
      if (!(await scenarioRunOpen(this.#o.db, claim.teamId, claim.scenarioRunId)))
        return "cancelled";
      await delay(this.#t.pollMs);
    }
  }
}

export const errorAttempt = (runId: string | null): ScenarioAttempt => ({
  outcome: "error",
  tested: null,
  runId,
  reply: null,
  toolCalls: [],
  verdict: null,
  verdictReason: null,
  tokensIn: 0,
  tokensOut: 0,
  costUsd: 0,
  judgeCostUsd: 0,
});

async function runState(tx: KaijuTx, teamId: string, runId: string) {
  const res = await tx.execute<{ ended: boolean; turns: string | number }>(sql`
    SELECT r.status NOT IN ('queued', 'running', 'waiting_approval') AS ended,
           (SELECT count(*) FROM run_usage u
             WHERE u.team_id = r.team_id AND u.run_id = r.id AND u.kind IN ('run', 'eval')) AS turns
      FROM runs r WHERE r.team_id = ${teamId} AND r.id = ${runId}`);
  const row = res.rows[0];
  return { ended: row?.ended ?? true, turns: Number(row?.turns ?? 0) };
}

interface ToolEvent extends Record<string, unknown> {
  type: string;
  tool_call_id: string | null;
  tool: string | null;
  is_error: boolean | null;
  code: string | null;
}

/**
 * The run's tool calls with their outcomes, in call order, from its events (names and outcomes
 * only, never inputs or outputs): `skipped` for a connector write the scenario run skipped,
 * `denied` for any other refusal, `allowed` for a call that ran.
 */
export function toolCallsOf(events: readonly ToolEvent[]): AgentScenarioToolCall[] {
  const calls = new Map<string, AgentScenarioToolCall>();
  const order: string[] = [];
  const touch = (id: string, tool: string) => {
    if (!calls.has(id)) {
      calls.set(id, { tool, outcome: "allowed" });
      order.push(id);
    }
  };
  for (const e of events) {
    if (e.tool_call_id === null || e.tool === null) continue;
    touch(e.tool_call_id, e.tool);
    const call = calls.get(e.tool_call_id);
    if (!call) continue;
    if (e.type === "policy.denied") {
      const skipped = e.code === "scenario_connector_write";
      calls.set(e.tool_call_id, {
        tool: call.tool,
        outcome: skipped ? "skipped" : "denied",
        ...(e.code === null ? {} : { reason: e.code }),
      });
    } else if (e.type === "tool.result" && call.outcome === "allowed") {
      calls.set(e.tool_call_id, { ...call, isError: e.is_error === true });
    }
  }
  return order
    .slice(0, AGENT_SCENARIO_TOOL_CALLS_MAX)
    .map((id) => calls.get(id))
    .filter((c): c is AgentScenarioToolCall => c !== undefined);
}

/** What the execution's run produced. */
async function observe(db: KaijuDb, claim: ClaimedScenario, runId: string) {
  return withTeam(db, claim.teamId, async (tx) => {
    const run = await tx.execute<{ status: string }>(sql`
      SELECT status FROM runs WHERE team_id = ${claim.teamId} AND id = ${runId}`);
    const started = await tx.execute<{ version: number | null; revision: number | null }>(sql`
      SELECT (payload ->> 'agent_version')::int AS version,
             (payload ->> 'draft_revision')::int AS revision
        FROM run_events
       WHERE team_id = ${claim.teamId} AND run_id = ${runId} AND type = 'run.started'
       ORDER BY seq LIMIT 1`);
    const usage = await tx.execute<Record<string, string | number | null>>(sql`
      SELECT coalesce(sum(cost_usd), 0) AS cost, coalesce(sum(input_tokens + cache_read_tokens
               + cache_write_tokens), 0) AS tokens_in, coalesce(sum(output_tokens), 0) AS tokens_out
        FROM run_usage
       WHERE team_id = ${claim.teamId} AND run_id = ${runId} AND kind IN ('run', 'eval')`);
    const failed = await tx.execute<{ code: string | null }>(sql`
      SELECT payload -> 'error' ->> 'code' AS code FROM run_events
       WHERE team_id = ${claim.teamId} AND run_id = ${runId} AND type = 'run.failed'
       ORDER BY seq DESC LIMIT 1`);
    const tools = await tx.execute<ToolEvent>(sql`
      SELECT type, payload ->> 'tool_call_id' AS tool_call_id, payload ->> 'tool' AS tool,
             (payload ->> 'is_error')::boolean AS is_error,
             payload -> 'reasons' -> 0 ->> 'code' AS code
        FROM run_events
       WHERE team_id = ${claim.teamId} AND run_id = ${runId}
         AND type IN ('tool.call', 'tool.result', 'policy.denied')
       ORDER BY seq`);
    const answers = await tx.execute<{ content: unknown }>(sql`
      SELECT payload -> 'message' -> 'content' AS content FROM thread_entries
       WHERE team_id = ${claim.teamId} AND thread_id = ${claim.threadId} AND type = 'message'
         AND payload -> 'message' ->> 'role' = 'assistant'
       ORDER BY seq DESC LIMIT 8`);
    const answer = answers.rows.map((r) => messageText(r.content)).find((t) => t.trim() !== "");
    const s = started.rows[0];
    const u = usage.rows[0] ?? {};
    return {
      status: run.rows[0]?.status ?? "failed",
      failureCode: failed.rows[0]?.code ?? null,
      tested: (claim.side === "draft" ? s?.revision : s?.version) ?? null,
      answer: answer ?? "",
      toolCalls: toolCallsOf(tools.rows),
      tokensIn: Number(u.tokens_in ?? 0),
      tokensOut: Number(u.tokens_out ?? 0),
      costUsd: Math.round(Number(u.cost ?? 0) * 1e6) / 1e6,
    };
  });
}
