import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { countBackgroundFailure } from "@kaiju/telemetry";
import { unzipSync } from "fflate";
import type pg from "pg";
import type { Logger } from "pino";
import { PROVENANCE_PATH, mirrorTagName } from "@kaiju/protocol";
import { skillPackageHashes } from "@kaiju/protocol/node";
import { scanTeams, teamSkillBackups, withTeam, WORKING_TEAM_STATES } from "@kaiju/db";
import { fireAndLog } from "../../async-util.js";
import { GitHostError } from "../../git-hosts/adapter.js";
import type { BlobStore } from "../../retention/blobs.js";
import { createPgReconcileLock } from "../../sandbox/reconcile-lock.js";
import { readVerified } from "../blob-read.js";
import {
  MirrorSession,
  MirrorVersionError,
  type MirrorAuthor,
  type MirrorLabels,
} from "../mirror/git-mirror.js";
import { redact } from "../mirror/runner.js";
import { isSkillRepo } from "../repos/same-repo.js";
import { BackupRefusal, backupHost, type BackupHostDeps } from "./host.js";
import {
  activeTeamBackup,
  pendingTeamVersions,
  recordBackupFailed,
  recordPushed,
  recordReached,
  recordVersionFailed,
  stillBacksUpTo,
  type PendingTeamVersion,
  type TeamBackupRow,
} from "./store.js";

/**
 * Pushes a Workspace's published skill versions to the repository its admin chose (KOBE-1194), with
 * the Catalog backup's git side ({@link MirrorSession}: commits are only added, tags never moved).
 * One push per Workspace at a time (an advisory lock), from a sweep over the Workspaces that have
 * a backup and right after a Workspace admin sets it up or retries. Nothing of a Workspace is
 * logged but its id: names and errors are for its own admins.
 */
export const TEAM_BACKUP_SWEEP_MS = 5 * 60_000;
/** Versions one pass pushes; the rest follow in the next. */
export const TEAM_BACKUP_BATCH = 50;

const AUTHOR: MirrorAuthor = { name: "Kaiju", email: "skills@kaiju.invalid" };
const LABELS: MirrorLabels = {
  about: "A published version of a Workspace's skill, backed up by Kaiju.",
  trailer: "Kaiju-Skill-Version",
};

export interface TeamBackupDeps extends BackupHostDeps {
  readonly pool: pg.Pool;
  readonly blobs: BlobStore | undefined;
  readonly log: Pick<Logger, "warn">;
  readonly now?: () => Date;
}

export type TeamBackupResult =
  | { readonly ran: false; readonly reason: "off" | "waiting" | "locked" | "no_store" }
  | { readonly ran: true; readonly pushed: number; readonly failed: number };

/** One Workspace's pass. */
export async function backUpTeam(deps: TeamBackupDeps, teamId: string): Promise<TeamBackupResult> {
  const { blobs } = deps;
  if (!blobs) return { ran: false, reason: "no_store" };
  const lock = createPgReconcileLock(
    deps.pool,
    (err) => deps.log.warn({ err }, "skill backup lock connection problem"),
    `kaiju.team-skill-backup:${teamId}`,
  );
  const r = await lock.runExclusive(() => run(deps, blobs, teamId));
  return r.ran ? r.value : { ran: false, reason: "locked" };
}

async function run(
  deps: TeamBackupDeps,
  blobs: BlobStore,
  teamId: string,
): Promise<TeamBackupResult> {
  const now = () => deps.now?.() ?? new Date();
  const { row, pending } = await withTeam(deps.db, teamId, async (tx) => ({
    row: await activeTeamBackup(tx, teamId),
    pending: await pendingTeamVersions(tx, teamId, now(), TEAM_BACKUP_BATCH),
  }));
  if (!row) return { ran: false, reason: "off" };
  if (row.nextAttemptAt && row.nextAttemptAt > now()) return { ran: false, reason: "waiting" };
  if (pending.length === 0) return { ran: true, pushed: 0, failed: 0 };
  const dir = await mkdtemp(path.join(tmpdir(), "kaiju-team-skills-"));
  let secret: string | undefined;
  try {
    const host = await backupHost(deps, teamId, row.connectionId, { id: row.hostRepoId });
    // Registered as a source after the backup was set up: a push would come back as an update.
    if (await deps.db.transaction((tx) => isSkillRepo(tx, host.repo.cloneUrl)))
      throw new BackupRefusal("repository", SOURCE_MESSAGE);
    const wire = await host.open();
    secret = wire.secret;
    const session = await MirrorSession.open(
      {
        url: host.repo.cloneUrl,
        branch: row.branch,
        http: wire.http,
        author: AUTHOR,
        labels: LABELS,
        now,
      },
      dir,
    );
    await recordReached(deps.db, row, host.repo.fullName);
    return await pushAll(deps, blobs, session, row, pending, now);
  } catch (err) {
    await recordBackupFailed(deps.db, row, said(err, secret), now());
    deps.log.warn({ team_id: teamId }, "skill backup failed");
    return { ran: true, pushed: 0, failed: pending.length };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export const SOURCE_MESSAGE =
  "This Kaiju already uses that repository for skills, so it can't also be a backup. Use another one.";

/** An error for the Workspace's admins, without the credential. */
function said(err: unknown, secret: string | undefined): string {
  const message = err instanceof Error ? err.message : String(err);
  // The adapters' errors are fixed texts; isomorphic-git's are the host's status line.
  return err instanceof BackupRefusal || err instanceof GitHostError
    ? message
    : redact(message, secret);
}

async function pushAll(
  deps: TeamBackupDeps,
  blobs: BlobStore,
  session: MirrorSession,
  row: TeamBackupRow,
  pending: readonly PendingTeamVersion[],
  now: () => Date,
): Promise<TeamBackupResult> {
  let pushed = 0;
  let failed = 0;
  for (const v of pending) {
    // Turned off, moved or disconnected meanwhile: nothing more is sent.
    if (!(await stillBacksUpTo(deps.db, row))) break;
    try {
      const { files, runtimeHash, packageHash } = await packageFiles(blobs, v);
      const tag = mirrorTagName(v.name, v.semver);
      const result = await session.mirror({
        registryVersionId: `${v.skillId}/${v.version}`,
        name: v.name,
        semver: v.semver,
        runtimeHash,
        packageHash,
        files,
        ...(v.namesakes > 0 ? { tag: `${tag}-r${v.namesakes + 1}` } : {}),
        behind: v.behind,
      });
      await recordPushed(deps.db, row, v, result, now());
      pushed += 1;
    } catch (err) {
      if (!(err instanceof MirrorVersionError)) throw err;
      await recordVersionFailed(deps.db, row, v, err.message, now());
      failed += 1;
    }
  }
  return { ran: true, pushed, failed };
}

/** The version's files as saved, verified against the stored hash. */
async function packageFiles(blobs: BlobStore, v: PendingTeamVersion) {
  let zip: Uint8Array | null;
  try {
    zip =
      v.packageStorageKey && v.packageHash
        ? await readVerified(blobs, v.packageStorageKey, v.packageHash, null)
        : await readVerified(blobs, v.storageKey, v.contentHash, v.sizeBytes);
  } catch {
    throw new MirrorVersionError("the version's stored bytes don't match its hash");
  }
  if (!zip) throw new MirrorVersionError("the version's package is not in the object store");
  const files = new Map<string, Uint8Array>(
    Object.entries(unzipSync(zip)).filter(([p]) => !p.endsWith("/") && p !== PROVENANCE_PATH),
  );
  try {
    return { files, ...skillPackageHashes(files) };
  } catch (err) {
    throw new MirrorVersionError(
      `the version's files are not a valid package: ${(err as Error).message}`,
    );
  }
}

/** One pass over every Workspace with a backup, one after the other. */
export async function sweepTeamBackups(deps: TeamBackupDeps): Promise<number> {
  const teams = await scanTeams(deps.db, "skill backup", WORKING_TEAM_STATES, async (tx, team) => {
    const [row] = await tx.select({ id: teamSkillBackups.teamId }).from(teamSkillBackups);
    return row ? team.id : undefined;
  });
  for (const id of teams) await backUpTeam(deps, id);
  return teams.length;
}

/** A pass for one Workspace soon, without waiting. */
export function kickTeamBackup(deps: TeamBackupDeps, teamId: string): void {
  fireAndLog(deps.log, "skill backup", backUpTeam(deps, teamId), { team_id: teamId });
}

/** The periodic job: a pass at start and every {@link TEAM_BACKUP_SWEEP_MS}. */
export class TeamSkillBackupJob {
  private timer: ReturnType<typeof setInterval> | undefined;
  private current: Promise<unknown> | undefined;

  constructor(
    private readonly deps: TeamBackupDeps,
    private readonly everyMs = TEAM_BACKUP_SWEEP_MS,
  ) {}

  start(): void {
    const pass = () => {
      this.current ??= sweepTeamBackups(this.deps)
        .catch((err: unknown) => {
          countBackgroundFailure("team-skill-backup");
          this.deps.log.warn({ err }, "skill backup sweep failed");
        })
        .finally(() => {
          this.current = undefined;
        });
    };
    pass();
    this.timer ??= setInterval(pass, this.everyMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.current;
  }
}
