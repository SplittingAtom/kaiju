import { countBackgroundFailure } from "@kaiju/telemetry";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { unzipSync } from "fflate";
import type { HttpClient } from "isomorphic-git";
import type pg from "pg";
import {
  PROVENANCE_PATH,
  canonicalJsonBytes,
  provenanceSchema,
  type SkillMirrorMissing,
} from "@kaiju/protocol";
import { skillPackageHashes } from "@kaiju/protocol/node";
import { signSiteEgressToken, type SessionSigningKey } from "@kaiju/session-token";
import type { Envelope, KaijuDb } from "@kaiju/db";
import { IMPORT_FETCH_MAX_BYTES } from "../import/service.js";
import { logger } from "../../logger.js";
import type { BlobStore } from "../../retention/blobs.js";
import { createPgReconcileLock } from "../../sandbox/reconcile-lock.js";
import { readPackage, type StoredPackage } from "../registry/review-diff.js";
import { readRegistrySettings } from "../registry/settings.js";
import {
  isPublicRepo,
  pushedBefore,
  readBackup,
  recordPublic,
  revealBackupToken,
  type BackupCredentials,
} from "./backup.js";
import { MirrorSession, MirrorVersionError, type MirrorAuthor } from "./git-mirror.js";
import { mirrorHttpClient } from "./http-client.js";
import {
  pendingMirrorVersions,
  recordMirrorFailure,
  markWithdrawn,
  planWithdrawals,
  recordMirrorSuccess,
  type PendingVersion,
  type WithdrawalPlan,
} from "./mirror-store.js";

/**
 * The catalog's git mirror job (KOBE-343, SK29): off unless a Site admin turns it on with an
 * https remote. Kicked after every approval and settings change, and swept every few minutes for
 * retries; one server replica at a time (advisory lock). Each run pushes the pending published
 * versions in approval order, through the egress proxy with a site egress token, with the
 * console's token, else the Kubernetes Secret's, as Basic credentials to the remote only. Failures back off per
 * version; a remote or transport failure stops the run, a version's own problem (bytes missing,
 * a conflicting tag) only skips that version. Nothing here ever reads the mirror back as a source.
 */
export const SKILL_MIRROR_LOCK = "kobe.skill-mirror";
export const SKILL_MIRROR_SWEEP_MS = 5 * 60_000;
export const SKILL_MIRROR_BATCH = 25;

export interface SkillMirrorDeps {
  readonly db: KaijuDb;
  readonly pool: Pick<pg.Pool, "connect">;
  readonly blobs: BlobStore;
  /** The chart's Secret (KOBE-343), used while the console has no token for the repository. */
  readonly credentials: BackupCredentials | null;
  /** Opens the console's token (KOBE-1193). */
  readonly envelope?: Envelope | undefined;
  /** The egress proxy and its signing key (site egress tokens); null: this server can't push. */
  readonly egress: { readonly proxyUrl: string; readonly key: SessionSigningKey } | null;
  readonly author: MirrorAuthor;
  readonly now?: () => Date;
  /** Tests: the HTTP client for a remote (no proxy). */
  readonly transport?: (remote: string, credentials: BackupCredentials | null) => HttpClient;
}

export type SweepResult =
  | { readonly ran: false; readonly reason: "off" | "not_ready" | "public" | "locked" }
  | { readonly ran: true; readonly pushed: number; readonly failed: number };

/** Removes the token (and its Basic encoding) from a message before it is stored or logged. */
export function redact(message: string, token: string | undefined, username?: string): string {
  if (!token) return message;
  let out = message.split(token).join("***");
  if (username) {
    const basic = Buffer.from(`${username}:${token}`).toString("base64");
    out = out.split(basic).join("***");
  }
  return out;
}

export interface MirrorAccess {
  readonly credentials: BackupCredentials | null;
  readonly from: "console" | "helm" | null;
  readonly missing: readonly SkillMirrorMissing[];
}

export interface MirrorReader {
  readonly credentials: BackupCredentials | null;
  readonly http: HttpClient;
}

interface Target {
  readonly url: string;
  readonly branch: string;
  readonly credentials: BackupCredentials | null;
}

/** An error's words without the token. */
const said = (err: unknown, { credentials }: Target): string =>
  redact(
    err instanceof Error ? err.message : String(err),
    credentials?.token,
    credentials?.username,
  );

export class SkillMirror {
  private running: Promise<SweepResult> | null = null;
  private again = false;

  constructor(private readonly deps: SkillMirrorDeps) {}

  /** What this server can push to `url` with, and what it lacks (shown in the console). */
  async access(url: string | null): Promise<MirrorAccess> {
    const row = url === null ? null : await readBackup(this.deps.db, url);
    const own = revealBackupToken(row, this.deps.envelope);
    const from = own !== null ? "console" : this.deps.credentials ? "helm" : null;
    return {
      credentials: own === "unreadable" ? null : (own ?? this.deps.credentials),
      from,
      missing: [
        ...(own === "unreadable" ? (["token_unreadable"] as const) : []),
        ...(from === null ? (["token"] as const) : []),
        ...(this.deps.egress || this.deps.transport ? [] : (["egress_proxy"] as const)),
      ],
    };
  }

  /** A client that reads the backup at `url` (KOBE-1195); null while this server can't reach it. */
  async reader(url: string, deadlineAt: number): Promise<MirrorReader | null> {
    const { credentials, missing } = await this.access(url);
    return missing.length > 0
      ? null
      : { credentials, http: this.http(url, credentials, deadlineAt) };
  }

  /** Runs a sweep soon; a kick during a run runs one more after it. */
  kick(): void {
    if (this.running) {
      this.again = true;
      return;
    }
    void this.sweep().catch((err: unknown) => {
      countBackgroundFailure("skill-mirror-sweep");
      logger.warn({ err }, "skill mirror sweep failed");
    });
  }

  /** Resolves once the sweep in flight (if any) has ended; never rejects (KOBE-709). */
  async idle(): Promise<void> {
    while (this.running) await this.running.catch(() => undefined);
  }

  async sweep(): Promise<SweepResult> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.sweepLocked();
    try {
      let result = await this.running;
      while (this.again) {
        this.again = false;
        this.running = this.sweepLocked();
        result = await this.running;
      }
      return result;
    } finally {
      this.running = null;
    }
  }

  private async sweepLocked(): Promise<SweepResult> {
    const settings = (await readRegistrySettings(this.deps.db)).mirror;
    if (!settings.enabled || !settings.url) return { ran: false, reason: "off" };
    const url = settings.url;
    const { credentials, missing } = await this.access(url);
    if (missing.length > 0) return { ran: false, reason: "not_ready" };
    const branch = settings.branch ?? "main";
    const lock = createPgReconcileLock(
      this.deps.pool,
      (err) => logger.warn({ err }, "skill mirror lock connection problem"),
      SKILL_MIRROR_LOCK,
    );
    const r = await lock.runExclusive(() => this.run({ url, branch, credentials }));
    return r.ran ? r.value : { ran: false, reason: "locked" };
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private http(
    url: string,
    credentials: BackupCredentials | null,
    deadlineAt?: number,
  ): HttpClient {
    if (this.deps.transport) return this.deps.transport(url, credentials);
    const egress = this.deps.egress as NonNullable<SkillMirrorDeps["egress"]>;
    return mirrorHttpClient({
      remote: url,
      credentials,
      ...(deadlineAt === undefined ? {} : { deadlineAt, maxResponseBytes: IMPORT_FETCH_MAX_BYTES }),
      proxy: { url: egress.proxyUrl, token: () => signSiteEgressToken("skill-mirror", egress.key) },
    });
  }

  /**
   * Whether anyone can read the repository, recorded for the console before anything is pushed
   * (KOBE-1193). The first push to a public one waits for a Site admin's confirmation; a
   * repository that already has the Catalog keeps getting it, whatever the answer.
   */
  private async mayPush(to: Target): Promise<boolean> {
    const before = await pushedBefore(this.deps.db, to.url);
    let open: boolean;
    try {
      open = await isPublicRepo(to.url, this.http(to.url, null));
    } catch (err) {
      if (before) return true;
      throw err;
    }
    await recordPublic(this.deps.db, to.url, open, this.now());
    if (!open || before) return true;
    return ((await readBackup(this.deps.db, to.url))?.publicOkAt ?? null) !== null;
  }

  private async run(to: Target): Promise<SweepResult> {
    const { url, branch } = to;
    // Withdrawn versions first: never pushed, and dropped from catalog.json even with nothing
    // else to push (P2-10).
    const plan = await planWithdrawals(this.deps.db, url, this.now());
    const pending = await pendingMirrorVersions(this.deps.db, url, this.now(), SKILL_MIRROR_BATCH);
    if (pending.length === 0 && plan.toCommit.length === 0)
      return { ran: true, pushed: 0, failed: 0 };
    try {
      if (!(await this.mayPush(to))) return { ran: false, reason: "public" };
    } catch (err) {
      if (pending[0]) await this.fail(pending[0], to, err);
      return { ran: true, pushed: 0, failed: 1 };
    }
    const dir = await mkdtemp(path.join(tmpdir(), "kaiju-skill-mirror-"));
    try {
      let session: MirrorSession;
      try {
        session = await MirrorSession.open(
          {
            url,
            branch,
            http: this.http(url, to.credentials),
            author: this.deps.author,
            now: () => this.now(),
            withdrawn: plan.withdrawn,
          },
          dir,
        );
      } catch (err) {
        // The remote is unreachable or refuses us: shown on the oldest pending version.
        if (pending[0]) await this.fail(pending[0], to, err);
        else this.warnWithdraw(err, to);
        return { ran: true, pushed: 0, failed: 1 };
      }
      if (!(await this.withdraw(session, to, plan))) return { ran: true, pushed: 0, failed: 1 };
      return await this.pushAll(session, to, pending);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** The catalog-only commit for newly withdrawn versions, then their records; false: failed. */
  private async withdraw(
    session: MirrorSession,
    to: Target,
    plan: WithdrawalPlan,
  ): Promise<boolean> {
    if (plan.toCommit.length === 0) return true;
    try {
      await session.withdrawFromCatalog();
    } catch (err) {
      // Not recorded: the next sweep tries the commit again.
      this.warnWithdraw(err, to);
      return false;
    }
    await markWithdrawn(this.deps.db, to.url, plan.toCommit, this.now());
    return true;
  }

  private warnWithdraw(err: unknown, to: Target): void {
    const error = said(err, to);
    logger.warn({ error }, "skill mirror catalog withdrawal failed");
  }

  private async pushAll(
    session: MirrorSession,
    to: Target,
    pending: readonly PendingVersion[],
  ): Promise<SweepResult> {
    let pushed = 0;
    let failed = 0;
    for (const v of pending) {
      try {
        const files = await this.packageFiles(v);
        const result = await session.mirror({
          registryVersionId: v.id,
          name: v.name,
          semver: v.semver,
          runtimeHash: v.runtimeHash,
          packageHash: v.packageHash,
          files,
        });
        await recordMirrorSuccess(this.deps.db, v, to.url, result, this.now());
        pushed += 1;
      } catch (err) {
        await this.fail(v, to, err);
        failed += 1;
        if (!(err instanceof MirrorVersionError)) break;
      }
    }
    return { ran: true, pushed, failed };
  }

  private async fail(v: PendingVersion, to: Target, err: unknown): Promise<void> {
    const message = said(err, to);
    logger.warn(
      { registryVersionId: v.id, name: v.name, semver: v.semver, error: message },
      "skill mirror push failed",
    );
    await recordMirrorFailure(this.deps.db, v, to.url, message, this.now());
  }

  /** The version's package files plus Kaiju's provenance.json. */
  private async packageFiles(v: PendingVersion): Promise<Map<string, Uint8Array>> {
    const files = await reviewedFiles(this.deps.blobs, v);
    const provenance = provenanceSchema.safeParse(v.provenance);
    if (provenance.success) files.set(PROVENANCE_PATH, canonicalJsonBytes(provenance.data));
    return files;
  }
}

/**
 * A Catalog version's package files, checked against both hashes the version records: what goes
 * under `skills/<name>/` is exactly the reviewed package.
 */
export async function reviewedFiles(
  blobs: BlobStore,
  v: StoredPackage,
): Promise<Map<string, Uint8Array>> {
  let zip: Uint8Array | null;
  try {
    zip = await readPackage(blobs, v);
  } catch {
    throw new MirrorVersionError("the version's stored bytes don't match its hash");
  }
  if (!zip) throw new MirrorVersionError("the version's package is not in the object store");
  const files = new Map<string, Uint8Array>(
    Object.entries(unzipSync(zip)).filter(([p]) => !p.endsWith("/") && p !== PROVENANCE_PATH),
  );
  let hashes: { runtimeHash: string; packageHash: string };
  try {
    hashes = skillPackageHashes(files);
  } catch (err) {
    // Names the paths and why (git-reserved names, case collisions, …).
    throw new MirrorVersionError(
      `the version's files are not a valid package: ${(err as Error).message}`,
    );
  }
  if (hashes.runtimeHash !== v.runtimeHash || hashes.packageHash !== v.packageHash)
    throw new MirrorVersionError(
      "the version's files don't hash to its runtime and package hashes",
    );
  return files;
}
