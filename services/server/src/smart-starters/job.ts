import { scanTeams, sql, WORKING_TEAM_STATES, type KaijuDb } from "@kaiju/db";
import { timeJob } from "@kaiju/telemetry";
import type { Logger } from "pino";
import type { ReconcileLock } from "../sandbox/reconcile-lock.js";
import { TEAM_SMART_STARTERS_RUN_AT, type SmartStarters } from "./refresh.js";
import { readSmartStartersAllowed, TEAM_SMART_STARTERS_SETTING } from "./settings.js";

/**
 * The nightly Smart Starters refresh (KOBE-894, spec SSD1). Every replica runs the hourly check;
 * a session advisory lock ({@link SMART_STARTERS_LOCK}, like the other periodic jobs) lets one run
 * a pass. A pass lists the working Workspaces whose switch is on (the Site must allow the
 * feature) and whose last refresh started {@link SMART_STARTERS_DUE_HOURS} or more hours ago
 * (`teams.settings` `smart_starters_run_at`, set when a refresh starts, failed or not, so a
 * failing Workspace is retried the next night rather than every hour), and refreshes them one at
 * a time. The listing uses `scanTeams()` (the accepted cross-team exception, CLAUDE.md); each
 * refresh then runs in its own `withTeam()` transactions, never inside the scan.
 */

export const SMART_STARTERS_LOCK = "kaiju.smart-starters";
export const SMART_STARTERS_CHECK_MS = 60 * 60_000;
/** A Workspace is due once a day; 20 h leaves room for the check's hourly drift. */
export const SMART_STARTERS_DUE_HOURS = 20;

/** Working Workspaces with Smart Starters on whose refresh is due, in name order. */
export async function dueWorkspaces(db: KaijuDb, now: Date): Promise<string[]> {
  if (!(await readSmartStartersAllowed(db))) return [];
  const dueBefore = new Date(now.getTime() - SMART_STARTERS_DUE_HOURS * 3_600_000).toISOString();
  return scanTeams(db, "smart starters due", WORKING_TEAM_STATES, async (tx, team) => {
    const res = await tx.execute<{ due: boolean }>(sql`
      SELECT (settings -> ${TEAM_SMART_STARTERS_SETTING}) = 'true'::jsonb
             AND (NOT (settings ? ${TEAM_SMART_STARTERS_RUN_AT})
                  OR (settings ->> ${TEAM_SMART_STARTERS_RUN_AT}) < ${dueBefore}) AS due
        FROM teams WHERE id = ${team.id} AND jsonb_typeof(settings) = 'object'`);
    return res.rows[0]?.due === true ? team.id : undefined;
  });
}

export interface SmartStartersPass {
  readonly due: number;
  readonly refreshed: number;
  readonly failed: number;
}

/** One pass: every due Workspace in turn; a failing one is logged and the rest still run. */
export async function runSmartStartersPass(
  db: KaijuDb,
  starters: SmartStarters,
  log: Pick<Logger, "warn">,
  now: Date = new Date(),
): Promise<SmartStartersPass> {
  const due = await dueWorkspaces(db, now);
  let refreshed = 0;
  let failed = 0;
  for (const teamId of due) {
    try {
      const out = await starters.refresh(teamId, { trigger: "nightly" });
      if (out.ok) refreshed += 1;
      else failed += 1;
    } catch (err) {
      failed += 1;
      log.warn({ err, team_id: teamId }, "smart starters refresh failed");
    }
  }
  return { due: due.length, refreshed, failed };
}

export class SmartStartersJob {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  /** The pass in flight (never rejects): `stop()` waits for it. */
  private current: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly o: {
      readonly db: KaijuDb;
      readonly starters: SmartStarters;
      readonly lock: ReconcileLock;
      readonly logger: Logger;
      readonly everyMs?: number;
    },
  ) {}

  /** One pass if no other replica runs one: `{ ran: false }` otherwise. */
  async runOnce(): Promise<{ readonly ran: boolean; readonly pass?: SmartStartersPass }> {
    const outcome = await this.o.lock.runExclusive(() =>
      runSmartStartersPass(this.o.db, this.o.starters, this.o.logger),
    );
    if (!outcome.ran) return { ran: false };
    if (outcome.value.due > 0) this.o.logger.info(outcome.value, "smart starters pass");
    return { ran: true, pass: outcome.value };
  }

  start(): void {
    const run = () => {
      if (this.running) return;
      this.running = true;
      this.current = timeJob("smart-starters", () => this.runOnce())
        .catch((err: unknown) => this.o.logger.error({ err }, "smart starters pass failed"))
        .finally(() => {
          this.running = false;
        });
    };
    run();
    this.timer ??= setInterval(run, this.o.everyMs ?? SMART_STARTERS_CHECK_MS);
    this.timer.unref();
  }

  stop(): Promise<unknown> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    return this.current;
  }
}
