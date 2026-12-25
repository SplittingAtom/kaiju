import { countBackgroundFailure } from "@kaiju/telemetry";
import { sql, teams, teamStateIn, withTeam, WORKING_TEAM_STATES, type KaijuDb } from "@kaiju/db";
import type { Logger } from "pino";
import type { BlobStore } from "../retention/blobs.js";
import type { ReconcileLock } from "../sandbox/reconcile-lock.js";
import {
  liveSandboxTeams,
  liveSandboxUsers,
  offboardSandbox,
  type OffboardOutcome,
} from "./destroy.js";
import { listOffboarded, startExport, type ExportStart, type OffboardedMember } from "./export.js";
import {
  departedMemoryOwners,
  departedNotOffboarded,
  dueForPurge,
  purgeDeparted,
} from "./purge.js";
import { reinstateReturning } from "./reinstate.js";
import { reopenRetentionInTx, reopenReturnedInTx } from "./reopen.js";
import { sweepDepartedDrafts } from "../retention/skill-drafts.js";
import { sweepDepartedGrants } from "../connectors/grant-departures.js";
import { sweepDeactivatedSiteCredentials } from "../connectors/site-credential-lifecycle.js";
import {
  purgePortableForUser,
  type PortablePurgeOutcome,
} from "../retention/site-semantic-memory.js";
import { sweepDepartedSkillEvals } from "../retention/skill-evals.js";
import {
  RETAIN_DAYS,
  type Departed,
  type OffboardProvider,
  type OffboardTrigger,
  type OffboardingContext,
} from "./types.js";

export { RETAIN_DAYS, type OffboardTrigger } from "./types.js";
export type { ExportStart, OffboardedMember, OffboardOutcome };

export const OFFBOARDING_SWEEP_LOCK = "kobe.offboarding-sweep";
/** Departures and purges handled per sweep (the next sweep goes on). */
const SWEEP_LIMIT = 200;

export interface SweepSummary {
  /** Sandboxes of departed members found still alive and destroyed now. */
  readonly offboarded: number;
  /** Volumes and workspace copies deleted after their 30 days. */
  readonly purged: number;
  /** Past retention but under a legal hold (kept). */
  readonly held: number;
  /**
   * Workbench drafts deleted 30 days after their author stopped being an active member of the
   * team (KOBE-320), whether or not the author ever had a sandbox there.
   */
  readonly drafts: number;
  /**
   * Connector grants of members who left the team or were deactivated (KOBE-696): deleted at once
   * by the removal or the deactivation; the sweep deletes any left behind, including grants from
   * before KOBE-696 (the one-off cleanup).
   */
  readonly grants: number;
  readonly failed: number;
}

export interface Offboarding {
  /** The sandbox provider exists only after the server deps (index.ts sets it). */
  setProvider(provider: OffboardProvider | undefined): void;
  /** Member removed from a team: destroy their sandbox there, keep the volume 30 days. */
  offboardMember(
    teamId: string,
    userId: string,
    trigger: OffboardTrigger,
  ): Promise<OffboardOutcome>;
  /** Account deactivated: every team's sandbox of the user. Throws if any team failed. */
  offboardUser(userId: string, trigger: OffboardTrigger): Promise<void>;
  /**
   * A site admin purges a deactivated person's portable memories (Q7, KOBE-386); until then they
   * are kept, and reactivation finds them unchanged. `paused`: KAIJU_RETENTION_PAUSED.
   */
  purgePortable(userId: string): Promise<PortablePurgeOutcome | { readonly status: "paused" }>;
  /**
   * The person was reactivated (KOBE-386 review H1): their 30-day records in the Workspaces they
   * are still a member of are reopened, so a later departure gets a fresh 30 days.
   */
  reopen(userId: string): Promise<void>;
  /** Team removed: every member's sandbox. Throws if any failed. */
  offboardTeam(teamId: string): Promise<number>;
  /** A returning member's wake: drops the old retained volume. False: refuse (legal hold). */
  reinstate(target: Departed): Promise<boolean>;
  list(teamId: string): Promise<OffboardedMember[]>;
  startExport(teamId: string, userId: string): Promise<ExportStart>;
  /** One pass: catch departures that were missed, then delete what is past its 30 days. */
  sweep(): Promise<SweepSummary>;
  /** Sweeps now and every `everyMs`, one replica at a time under `lock`; returns a stop function. */
  start(options: {
    readonly lock: ReconcileLock;
    readonly everyMs: number;
  }): () => Promise<unknown>;
}

export interface OffboardingOptions {
  readonly db: KaijuDb;
  readonly blobs: BlobStore | undefined;
  readonly log: Pick<Logger, "info" | "warn" | "error" | "debug">;
  /** KAIJU_RETENTION_PAUSED (KOBE-243): the sweep and the purge do nothing. */
  readonly paused?: boolean;
}

async function settle<T>(items: readonly T[], run: (item: T) => Promise<unknown>): Promise<void> {
  const results = await Promise.allSettled(items.map(run));
  const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failed.length > 0) {
    throw new AggregateError(
      failed.map((f) => f.reason),
      `${failed.length} of ${items.length} offboardings failed`,
    );
  }
}

export function createOffboarding(options: OffboardingOptions): Offboarding {
  let provider: OffboardProvider | undefined;
  const ctx: OffboardingContext = {
    db: options.db,
    blobs: options.blobs,
    log: options.log,
    paused: options.paused ?? false,
    provider: () => provider,
  };
  const log = options.log;

  const sweep = async (): Promise<SweepSummary> => {
    let offboarded = 0;
    let purged = 0;
    let held = 0;
    let drafts = 0;
    let grants = 0;
    let failed = 0;
    // After a restore from an older backup, "departed" and "due" are judged from stale rows: a
    // member re-added since would look long gone and lose their live volume (KOBE-243).
    if (ctx.paused) return { offboarded, purged, held, drafts, grants, failed };
    // KOBE-386 review H1 backstop: a returned member's record is reopened before anything is due.
    for (const team of await ctx.db
      .select({ id: teams.id })
      .from(teams)
      .where(teamStateIn(WORKING_TEAM_STATES))) {
      await withTeam(ctx.db, team.id, (tx) => reopenReturnedInTx(tx, team.id)).catch(
        (err: unknown) => {
          failed += 1;
          log.error({ err, team_id: team.id }, "reopening returned members failed");
        },
      );
    }
    for (const departed of await departedNotOffboarded(ctx, SWEEP_LIMIT)) {
      try {
        if ((await offboardSandbox(ctx, departed, "reconciled")) === "offboarded") offboarded += 1;
      } catch (err) {
        failed += 1;
        log.error(
          { err, team_id: departed.teamId, user_id: departed.userId },
          "offboarding failed",
        );
      }
    }
    // KOBE-386: departed owners of personal semantic memories with no sandbox record get one.
    for (const departed of await departedMemoryOwners(ctx, SWEEP_LIMIT)) {
      try {
        if ((await offboardSandbox(ctx, departed, "reconciled")) === "offboarded") offboarded += 1;
      } catch (err) {
        failed += 1;
        log.error(
          { err, team_id: departed.teamId, user_id: departed.userId },
          "offboarding of a memory owner failed",
        );
      }
    }
    for (const due of await dueForPurge(ctx, SWEEP_LIMIT)) {
      try {
        const outcome = await purgeDeparted(ctx, due);
        if (outcome === "deleted") purged += 1;
        if (outcome === "held") held += 1;
      } catch (err) {
        failed += 1;
        log.error({ err, team_id: due.teamId, user_id: due.userId }, "volume purge failed");
      }
    }
    try {
      drafts = await sweepDepartedDrafts(ctx.db, RETAIN_DAYS);
    } catch (err) {
      failed += 1;
      log.error({ err }, "departed authors' drafts purge failed");
    }
    try {
      // KOBE-325: a departed starter's finished eval runs, after the same retention.
      await sweepDepartedSkillEvals(ctx.db, ctx.blobs, RETAIN_DAYS);
    } catch (err) {
      failed += 1;
      log.error({ err }, "departed starters' skill evals purge failed");
    }
    try {
      grants = await sweepDepartedGrants(ctx.db, { log });
    } catch (err) {
      failed += 1;
      log.error({ err }, "departed members' connector grants cleanup failed");
    }
    try {
      // KOBE-934: Site credentials of deactivated accounts (a failed deactivation hook's leftovers).
      grants += await sweepDeactivatedSiteCredentials(ctx.db, { log });
    } catch (err) {
      failed += 1;
      log.error({ err }, "deactivated members' site credentials cleanup failed");
    }
    return { offboarded, purged, held, drafts, grants, failed };
  };

  return {
    setProvider(next) {
      provider = next;
    },
    offboardMember: (teamId, userId, trigger) => offboardSandbox(ctx, { teamId, userId }, trigger),
    async offboardUser(userId, trigger) {
      const teamIds = await liveSandboxTeams(ctx, userId);
      await settle(teamIds, (teamId) => offboardSandbox(ctx, { teamId, userId }, trigger));
    },
    purgePortable: async (userId) =>
      ctx.paused ? { status: "paused" as const } : purgePortableForUser(ctx.db, userId),
    async reopen(userId) {
      for (const team of await ctx.db
        .select({ id: teams.id })
        .from(teams)
        .where(teamStateIn(WORKING_TEAM_STATES))) {
        await withTeam(ctx.db, team.id, async (tx) => {
          const member = await tx.execute(sql`
            SELECT 1 FROM team_members WHERE team_id = ${team.id} AND user_id = ${userId}`);
          if ((member.rowCount ?? 0) > 0) await reopenRetentionInTx(tx, team.id, [userId]);
        });
      }
    },
    async offboardTeam(teamId) {
      const userIds = await liveSandboxUsers(ctx, teamId);
      await settle(userIds, (userId) => offboardSandbox(ctx, { teamId, userId }, "team_removed"));
      return userIds.length;
    },
    reinstate: (target) => reinstateReturning(ctx, target),
    list: (teamId) => listOffboarded(ctx, teamId),
    startExport: (teamId, userId) => startExport(ctx, teamId, userId),
    sweep,
    start({ lock, everyMs }) {
      let running = false;
      // The pass in flight (never rejects): the stop function waits for it (KOBE-709).
      let current: Promise<unknown> = Promise.resolve();
      const run = () => {
        if (running) return;
        running = true;
        current = lock
          .runExclusive(sweep)
          .then((outcome) => {
            if (!outcome.ran) return log.debug("offboarding sweep: another replica runs it");
            const s = outcome.value;
            if (s.offboarded + s.purged + s.held + s.drafts + s.grants + s.failed > 0)
              log.info(s, "offboarding sweep");
          })
          .catch((err: unknown) => {
            countBackgroundFailure("offboarding");
            log.warn({ err }, "offboarding sweep failed");
          })
          .finally(() => {
            running = false;
          });
      };
      run();
      const timer = setInterval(run, everyMs);
      timer.unref();
      return () => {
        clearInterval(timer);
        return current;
      };
    },
  };
}
