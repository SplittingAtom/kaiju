import { countBackgroundFailure } from "@kaiju/telemetry";
import type { KaijuDb, KaijuTx } from "@kaiju/db";
import type { Logger } from "pino";
import type { SandboxAuthenticator } from "./auth.js";
import { collectAll, collectWorkspace, type CollectOptions, type CollectResult } from "./gc.js";
import type { WorkspaceOwner } from "./keys.js";
import type { ObjectStore } from "./object-store.js";
import { DEFAULT_TEAM_MAX_OBJECTS } from "../uploads/settings.js";
import {
  limitsQuota,
  resolveLimits,
  withTeamStorage,
  type QuotaCheck,
  type WorkspaceLimits,
} from "./quota.js";
import { workspaceRoutes, type WorkspaceRoutesDeps } from "./routes.js";
import {
  deleteServerFile,
  putServerFile,
  type ServerFile,
  type ServerWriteArea,
  type StoredEntry,
} from "./store.js";

export interface WorkspaceSyncOptions {
  readonly db: KaijuDb;
  readonly objects: ObjectStore;
  /** Object key prefix (KAIJU_S3_PREFIX), "" or ending in "/". */
  readonly prefix: string;
  readonly limits: WorkspaceLimits;
  /** KOBE-53 seam: D26's per-team quota. Default: {@link limitsQuota}. */
  readonly quota?: QuotaCheck;
  /**
   * KOBE-185: when set, the default check also enforces the team storage quota (the same one
   * uploads use, with this site default) under the team's storage lock. Ignored with `quota`.
   */
  readonly teamStorageDefaultBytes?: number;
  /** Object budget of a team without its own (GV2, KOBE-579); default 2 000 000. */
  readonly teamMaxObjectsDefault?: number;
  readonly collect?: Partial<Omit<CollectOptions, "prefix">>;
  readonly log: Pick<Logger, "error" | "warn" | "info">;
  /**
   * KAIJU_RETENTION_PAUSED (KOBE-243): no collection runs, timed or on quota pressure. After a
   * restore from an older backup, rows would judge live blobs unused.
   */
  readonly paused?: boolean;
  /** Overrides of the routes' database caps and timeouts (tests). */
  readonly dbLimits?: WorkspaceRoutesDeps["dbLimits"];
}

export const COLLECT_DEFAULTS = {
  // Long enough for a reader that resolved an entry to fetch it (downloads, shareFile).
  blobGraceMs: 15 * 60_000,
  tombstoneTtlMs: 7 * 24 * 60 * 60_000,
  batch: 500,
  budgetMs: 20_000,
} as const;

const KICK_EVERY_MS = 5 * 60_000;
const KICK_BUDGET_MS = 5_000;

export interface WorkspaceSync {
  /** The sandbox-facing endpoints (mount at WORKSPACE_SYNC_PATH on the sandbox listener). */
  routes(authenticate: SandboxAuthenticator): ReturnType<typeof workspaceRoutes>;
  /** One collection pass now. */
  collect(): Promise<CollectResult>;
  /** Resolves when the quota-pressure collection in flight (if any) has fully finished. */
  settled(): Promise<void>;
  /** Runs `collect` every `everyMs` (jittered); returns a stop function. */
  /** Collects on a jittered timer; the stop function resolves once a pass in flight ended. */
  startCollector(everyMs: number): () => Promise<unknown>;
  /**
   * A server write into a workspace (KOBE-53/54/57): `store.putServerFile` with this site's
   * key prefix (the object must be under the team's tree, and inside `users/` the user's own)
   * and row cap. In the caller's team transaction.
   */
  putServerFile(
    tx: KaijuTx,
    owner: WorkspaceOwner,
    file: ServerFile,
    area: ServerWriteArea,
  ): Promise<StoredEntry>;
  deleteServerFile(
    tx: KaijuTx,
    owner: WorkspaceOwner,
    path: string,
  ): Promise<StoredEntry | undefined>;
  readonly objects: ObjectStore;
  readonly prefix: string;
  /** This site's limits and quota check, for server writes that must honour them (KOBE-148). */
  readonly limits: WorkspaceLimits;
  readonly quota: QuotaCheck;
  /**
   * The member's own limits alone, without the team's storage and its lock: for server writes that
   * check the team's after they audited (`checkTeamStorage`, KOBE-1219).
   */
  readonly memberQuota: QuotaCheck;
  /** The site default of the team object budget (GV2): pushes and uploads of new content. */
  readonly teamMaxObjects: number;
}

export function createWorkspaceSync(options: WorkspaceSyncOptions): WorkspaceSync {
  const { db, objects, prefix, limits, log } = options;
  const memberQuota = options.quota ?? limitsQuota(limits);
  const quota =
    options.quota ??
    (options.teamStorageDefaultBytes === undefined
      ? memberQuota
      : withTeamStorage(memberQuota, options.teamStorageDefaultBytes));
  const collectOptions: CollectOptions = { ...COLLECT_DEFAULTS, ...options.collect, prefix };
  const collect = (): Promise<CollectResult> =>
    options.paused
      ? Promise.resolve({ blobs: 0, bytes: 0, tombstones: 0 })
      : collectAll(db, objects, collectOptions, log);
  const maxRows = resolveLimits(limits).maxRows;
  const teamMaxObjects = options.teamMaxObjectsDefault ?? DEFAULT_TEAM_MAX_OBJECTS;
  const kicked = new Map<string, number>();
  let kicking = false;
  let kickRun: Promise<void> = Promise.resolve();
  return {
    objects,
    prefix,
    limits,
    quota,
    memberQuota,
    teamMaxObjects,
    putServerFile: (tx, owner, file, area) =>
      putServerFile(tx, owner, file, { prefix, area, maxRows }),
    deleteServerFile: (tx, owner, path) => deleteServerFile(tx, owner, path),
    routes: (authenticate) =>
      workspaceRoutes({
        db,
        objects,
        authenticate,
        prefix,
        limits,
        quota,
        teamMaxObjects,
        log,
        ...(options.dbLimits ? { dbLimits: options.dbLimits } : {}),
        onQuotaPressure: (owner) => {
          // A workspace at its upload budget: collect it now (at most every 5 minutes) rather
          // than at the next hourly pass, so released content past its grace frees room.
          // One such collection per replica at a time (each holds a connection for its budget).
          const key = `${owner.teamId}:${owner.userId}`;
          const last = kicked.get(key) ?? 0;
          if (options.paused || kicking || Date.now() - last < KICK_EVERY_MS) return;
          if (kicked.size > 10_000) kicked.clear();
          kicked.set(key, Date.now());
          kicking = true;
          kickRun = collectWorkspace(db, objects, owner, {
            ...collectOptions,
            budgetMs: KICK_BUDGET_MS,
          })
            .then(() => undefined)
            .catch((err: unknown) =>
              log.error({ err }, "workspace collection on quota pressure failed"),
            )
            .finally(() => {
              kicking = false;
            });
        },
      }),
    collect,
    settled: () => kickRun,
    startCollector(everyMs) {
      let timer: NodeJS.Timeout | undefined;
      let stopped = false;
      let current: Promise<unknown> = Promise.resolve();
      const schedule = () => {
        if (stopped) return;
        timer = setTimeout(
          () => {
            current = collect()
              .catch((err: unknown) => {
                countBackgroundFailure("workspace-collector");
                log.error({ err }, "workspace collection failed");
              })
              .finally(schedule);
          },
          everyMs * (0.5 + Math.random()),
        );
        timer.unref();
      };
      schedule();
      return () => {
        stopped = true;
        clearTimeout(timer);
        return current;
      };
    },
  };
}
