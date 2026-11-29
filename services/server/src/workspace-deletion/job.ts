import { asc, eq, teams } from "@kaiju/db";
import { timeJob } from "@kaiju/telemetry";
import type { Logger } from "pino";
import type { Mailer } from "../mail/mailer.js";
import type { ReconcileLock } from "../sandbox/reconcile-lock.js";
import { applyApprovalEffects, type DeletionEffectsDeps } from "./effects.js";
import { noticeMembers, reminderDue } from "./notify.js";

/**
 * The grace period's own pass (KOBE-790, spec delete-workspace §5.4), one replica at a time, over
 * every Workspace pending deletion:
 * - repeats the approval's stops (idempotent): a step that failed at the approval, a sandbox that
 *   was busy then, or a run a request started just before the approval committed (review L1);
 * - writes and mails the members' notices: the approval's own if it is missing, and the reminders
 *   7 days and 1 day before `delete_after`.
 * Only `pending_deletion` Workspaces: an active one has nothing to stop, a deleting one belongs
 * to the deletion job (DW-6).
 */
export const WORKSPACE_DELETION_NOTICES_LOCK = "kaiju.workspace-deletion-notices";
export const WORKSPACE_DELETION_NOTICES_MS = 15 * 60_000;

export interface DeletionNoticesDeps extends DeletionEffectsDeps {
  readonly mailer: Mailer;
  readonly publicUrl: string;
  readonly log: Pick<Logger, "error" | "info" | "warn">;
  readonly now?: () => number;
}

export interface DeletionNoticesPass {
  readonly workspaces: number;
  readonly noticed: number;
}

export async function sweepDeletionNotices(d: DeletionNoticesDeps): Promise<DeletionNoticesPass> {
  const pending = await d.db
    .select({
      id: teams.id,
      name: teams.name,
      approvedBy: teams.deletionApprovedBy,
      approvedAt: teams.deletionApprovedAt,
      deleteAfter: teams.deleteAfter,
    })
    .from(teams)
    .where(eq(teams.state, "pending_deletion"))
    .orderBy(asc(teams.id));
  let noticed = 0;
  const now = d.now?.() ?? Date.now();
  for (const t of pending) {
    if (!t.approvedBy || !t.approvedAt || !t.deleteAfter) continue;
    const team = { id: t.id, name: t.name };
    try {
      const effects = await applyApprovalEffects(d, t.id, t.approvedBy);
      const did = Object.entries(effects.done).filter(([, n]) => n > 0);
      if (did.length > 0) {
        d.log.info(
          { team_id: t.id, done: Object.fromEntries(did) },
          "workspace deletion: stopped what was left",
        );
      }
      const input = { team, approverId: t.approvedBy, deleteAfter: t.deleteAfter };
      noticed += await noticeMembers(d, { ...input, notice: "scheduled" });
      const reminder = reminderDue(t.approvedAt, t.deleteAfter, now);
      if (reminder) noticed += await noticeMembers(d, { ...input, notice: reminder });
    } catch (err) {
      d.log.error({ err, team_id: t.id }, "workspace deletion notices pass failed for a team");
    }
  }
  return { workspaces: pending.length, noticed };
}

/** Runs {@link sweepDeletionNotices} every 15 minutes under a leader lock. */
export class DeletionNoticesJob {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  /** The pass in flight (never rejects): `stop()` waits for it. */
  private current: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly d: DeletionNoticesDeps & {
      readonly lock: ReconcileLock;
      readonly everyMs?: number;
    },
  ) {}

  async runOnce(): Promise<DeletionNoticesPass | undefined> {
    const outcome = await this.d.lock.runExclusive(() => sweepDeletionNotices(this.d));
    return outcome.ran ? outcome.value : undefined;
  }

  start(): void {
    const run = () => {
      if (this.running) return;
      this.running = true;
      this.current = timeJob("workspace-deletion-notices", () => this.runOnce())
        .catch((err: unknown) => this.d.log.error({ err }, "workspace deletion notices failed"))
        .finally(() => {
          this.running = false;
        });
    };
    run();
    this.timer ??= setInterval(run, this.d.everyMs ?? WORKSPACE_DELETION_NOTICES_MS);
    this.timer.unref();
  }

  stop(): Promise<unknown> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    return this.current;
  }
}
