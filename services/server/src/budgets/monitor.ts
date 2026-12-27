import { countBackgroundFailure } from "@kaiju/telemetry";
import { PartialPassError, untracked, type PassTracker } from "../system-health/job-runs.js";
import {
  BUDGET_THRESHOLDS,
  lineUsedUp,
  loadTeamBudgetLines,
  MODELS_CHANNEL,
  MODELS_SPEND_PREFIX,
  sql,
  SYSTEM_ACTOR,
  teams,
  teamStateIn,
  thresholdReached,
  withTeam,
  WORKING_TEAM_STATES,
  type BudgetLine,
  type BudgetScope,
  type BudgetThreshold,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import type { BudgetStopCommand } from "@kaiju/protocol";
import type { Logger } from "pino";
import { recordAudit } from "../audit/record.js";
import type { Mailer } from "../mail/mailer.js";
import { deliverBudgetEmails } from "./outbox.js";
import { createListenClient, type ListenClient } from "../pg-listen.js";

/**
 * Watches spend against budgets (KOBE-42, D30) and acts on it:
 *
 * - **80 %**: a warning, recorded once per budget and period (`budget_alerts`) and emailed (team
 *   admins; for a member budget the member too; site admins for the site budget). Members
 *   see it in the chat (`GET /v1/team/budget-status`).
 * - **100 %**: the same, audited `models.budget.reached`, and every active run at that level is
 *   budget-stopped (`stopForBudget`): queued runs end now, running ones after their current step,
 *   pending approvals expire. The run gate and the model gateway's call gate refuse new runs and
 *   new model calls from the same numbers.
 *
 * Triggered by the shims' `spend:<team>` hints (right after usage rows land, on the process's shared
 * LISTEN connection, KOBE-704) and by a sweep over every team (`intervalMs`), which also delivers
 * the email outbox; the sweep is the safety net for hints missed while that connection was down. Every replica may evaluate:
 * alerts are unique per period in Postgres and `stopForBudget` is idempotent.
 */
export interface BudgetMonitorOptions {
  readonly db: KaijuDb;
  /** The process's shared LISTEN connection (KOBE-704); never closed here. */
  readonly listen?: ListenClient;
  /** Without `listen`: app-role URL of a LISTEN connection of the monitor's own (tests). */
  readonly connectionString?: string;
  readonly runs: { stopForBudget(command: BudgetStopCommand): Promise<readonly string[]> };
  readonly mailer: Mailer;
  readonly publicUrl: string;
  readonly logger: Logger;
  readonly intervalMs?: number;
  readonly now?: () => Date;
}

/** What a follow-up evaluation skipped after `close()` reports. */
const NOTHING: Evaluation = Object.freeze({ alerts: 0, stopped: [] });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Evaluation {
  /** Alerts recorded by this evaluation (new thresholds crossed). */
  readonly alerts: number;
  /** Budget stops requested: `<scope>` or `user:<id>`. */
  readonly stopped: readonly string[];
}

/** The sweep over every team, unless `intervalMs` sets another. */
export const BUDGET_SWEEP_MS = 30_000;

export class BudgetMonitor {
  private owned: ListenClient | undefined;
  private unlisten: (() => void) | undefined;
  private timer: NodeJS.Timeout | undefined;
  private readonly pending = new Map<string, NodeJS.Timeout>();
  private readonly running = new Map<string, Promise<Evaluation>>();
  /** The evaluation each team gets once its running one ends (see `evaluate`). */
  private readonly following = new Map<string, Promise<Evaluation>>();
  private closed = false;
  private sweeping: Promise<boolean> | undefined;

  constructor(private readonly options: BudgetMonitorOptions) {}

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  /** `track`: the background job record (KOBE-928); a sweep with a failed part fails its pass. */
  start(track: PassTracker = untracked): void {
    this.listen();
    const pass = async () => {
      if (!(await this.sweepAll())) throw new PartialPassError("budget sweep");
    };
    this.timer = setInterval(
      () =>
        void track(pass).catch(() => {
          // Logged where it failed (the sweep or a team's evaluation).
          countBackgroundFailure("budgets");
        }),
      this.options.intervalMs ?? BUDGET_SWEEP_MS,
    );
    this.timer.unref();
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    for (const t of this.pending.values()) clearTimeout(t);
    this.pending.clear();
    this.unlisten?.();
    await this.owned?.close();
    await Promise.allSettled([...this.running.values(), ...this.following.values()]);
  }

  private listen(): void {
    if (this.closed || this.unlisten) return;
    let listen = this.options.listen;
    if (!listen) {
      if (!this.options.connectionString) throw new Error("budget monitor: no LISTEN connection");
      listen = this.owned = createListenClient({
        connectionString: this.options.connectionString,
        applicationName: "kaiju-budgets",
      });
    }
    // No resync on (re)connect: the periodic sweep re-reads every team anyway.
    this.unlisten = listen.subscribe(MODELS_CHANNEL, {
      notification: (payload) => {
        if (!payload.startsWith(MODELS_SPEND_PREFIX)) return;
        const teamId = payload.slice(MODELS_SPEND_PREFIX.length);
        if (UUID.test(teamId)) this.soon(teamId.toLowerCase());
      },
    });
  }

  /** Evaluates a team shortly (hints for one team within 100 ms share one evaluation). */
  soon(teamId: string): void {
    if (this.closed || this.pending.has(teamId)) return;
    const t = setTimeout(() => {
      this.pending.delete(teamId);
      void this.evaluate(teamId).catch((err: unknown) =>
        this.options.logger.error({ err, teamId }, "budget evaluation failed"),
      );
    }, 100);
    t.unref();
    this.pending.set(teamId, t);
  }

  /** Every team, then the email outbox. Never throws; a sweep already running is joined. */
  async sweep(): Promise<void> {
    await this.sweepAll();
  }

  /** `sweep()`, answering whether every part of it succeeded (each failure is logged). */
  private sweepAll(): Promise<boolean> {
    this.sweeping ??= this.sweepOnce().finally(() => {
      this.sweeping = undefined;
    });
    return this.sweeping;
  }

  private async sweepOnce(): Promise<boolean> {
    let ok = true;
    try {
      const all = await this.options.db
        .select({ id: teams.id })
        .from(teams)
        .where(teamStateIn(WORKING_TEAM_STATES));
      for (const team of all) {
        if (this.closed) return ok;
        await this.evaluate(team.id).catch((err: unknown) => {
          ok = false;
          this.options.logger.error({ err, teamId: team.id }, "budget evaluation failed");
        });
      }
      await this.deliver();
      return ok;
    } catch (err) {
      this.options.logger.error({ err }, "budget sweep failed");
      return false;
    }
  }

  deliver(): Promise<number> {
    return deliverBudgetEmails(this.options);
  }

  /**
   * One team's budgets now. An evaluation already under way may have read the budgets before the
   * spend or change that prompted this call (KOBE-415: a budget change's evaluation swallowed the
   * usage hint that followed it), so a call during one gets the next evaluation, started when it
   * ends; calls meanwhile share that one.
   */
  evaluate(teamId: string): Promise<Evaluation> {
    const next = this.following.get(teamId);
    if (next) return next;
    const current = this.running.get(teamId);
    if (!current) return this.startEvaluation(teamId);
    const after = current
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        this.following.delete(teamId);
        // Closed meanwhile: nothing more is evaluated (the database may be going away).
        return this.closed ? NOTHING : this.startEvaluation(teamId);
      });
    this.following.set(teamId, after);
    return after;
  }

  private startEvaluation(teamId: string): Promise<Evaluation> {
    const run = this.evaluateOnce(teamId).finally(() => {
      if (this.running.get(teamId) === run) this.running.delete(teamId);
    });
    this.running.set(teamId, run);
    return run;
  }

  private async evaluateOnce(teamId: string): Promise<Evaluation> {
    const { db, logger } = this.options;
    const loaded = await withTeam(db, teamId, (tx) => loadTeamBudgetLines(tx, teamId, this.now()));
    // Budgets only: the team eval cap (KOBE-327) is enforced per call and never stops runs here.
    const lines = loaded.lines.filter(
      (l): l is BudgetLine & { readonly scope: BudgetScope } => l.scope !== "eval",
    );
    // Stops first (KOBE-42 review): nothing about alerts or email may delay ending runs. Widest
    // first; a narrower stop of the same runs is then a no-op.
    const stopped: string[] = [];
    const seen = new Set<string>();
    for (const line of lines.filter(lineUsedUp)) {
      const key = line.scope === "user" ? `user:${line.userId ?? ""}` : line.scope;
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        const affected = await this.options.runs.stopForBudget({
          team_id: teamId,
          scope: line.scope,
          ...(line.scope === "user" && line.userId ? { user_id: line.userId } : {}),
        });
        if (affected.length > 0) {
          logger.info({ teamId, scope: line.scope, runs: affected.length }, "budget stop");
        }
        stopped.push(key);
      } catch (err) {
        // Some runs could not be stopped: the next evaluation tries again.
        logger.error({ err, teamId, scope: line.scope }, "budget stop failed");
      }
    }
    let alerts = 0;
    let siteReached = false;
    for (const line of lines) {
      for (const threshold of BUDGET_THRESHOLDS) {
        if (!thresholdReached(line, threshold)) continue;
        try {
          if (await this.alert(teamId, line, threshold)) {
            alerts++;
            if (line.scope === "site" && threshold === 100) siteReached = true;
          }
        } catch (err) {
          // One alert (e.g. its budget changed meanwhile) never blocks the others.
          logger.error({ err, teamId, scope: line.scope, threshold }, "budget alert failed");
        }
      }
    }
    // The site budget just ran out: stop every team's runs now, not at the next sweep.
    if (siteReached) void this.sweep();
    if (alerts > 0) await this.deliver();
    return { alerts, stopped };
  }

  /**
   * Records a crossed threshold once per budget and period; true when this call recorded it. The
   * database verifies it (current period, configured limit, real spend) and queues its emails
   * (budget_alerts triggers); a team's alerts are written in its own context (RLS).
   */
  private async alert(
    teamId: string,
    line: BudgetLine & { readonly scope: BudgetScope },
    threshold: BudgetThreshold,
  ): Promise<boolean> {
    const { db } = this.options;
    const alertTeam = line.scope === "site" ? null : teamId;
    const alertUser = line.scope === "user" ? (line.userId ?? null) : null;
    const write = async (tx: KaijuTx): Promise<boolean> => {
      const known = await tx.execute(sql`
        SELECT 1 FROM budget_alerts
         WHERE team_id IS NOT DISTINCT FROM ${alertTeam}::uuid
           AND user_id IS NOT DISTINCT FROM ${alertUser}::uuid
           AND scope = ${line.scope} AND unit = ${line.unit} AND period = ${line.period}
           AND period_start = ${line.periodStart}::date AND threshold = ${threshold}`);
      if (known.rows.length > 0) return false;
      const inserted = await tx.execute<{ id: string }>(sql`
        INSERT INTO budget_alerts (team_id, user_id, scope, unit, period, period_start,
                                   threshold, limit_amount, spent_amount)
        VALUES (${alertTeam}, ${alertUser}, ${line.scope}, ${line.unit}, ${line.period},
                ${line.periodStart}::date, ${threshold}, ${line.limit}, ${line.spent})
        ON CONFLICT ON CONSTRAINT budget_alerts_once DO NOTHING
        RETURNING id, spent_amount`);
      const row = inserted.rows[0];
      if (!row) return false;
      if (threshold === 100) {
        await recordAudit(tx, {
          action: "models.budget.reached",
          actor: SYSTEM_ACTOR,
          ...(alertTeam ? { teamId: alertTeam } : {}),
          target: {
            scope: line.scope,
            ...(alertUser ? { userId: alertUser } : {}),
            period: line.period,
            periodStart: line.periodStart,
            unit: line.unit,
            limit: line.limit,
            spent: Math.round(line.spent * 1e6) / 1e6,
          },
        });
      }
      return true;
    };
    return alertTeam ? withTeam(db, alertTeam, write) : db.transaction(write);
  }
}
