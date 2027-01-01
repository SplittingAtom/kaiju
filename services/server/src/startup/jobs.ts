import { backfillImageInput } from "../models/image-backfill.js";
import {
  KEY_FINGERPRINT_PURPOSE,
  PROVIDER_KEY_PURPOSE,
  SecretBox,
  VIRTUAL_KEY_PURPOSE,
  deriveKey,
} from "@kaiju/db";
import type { Logger } from "pino";
import { logger as rootLogger } from "../logger.js";
import { startPassInterval } from "../loops.js";
import {
  AUDIT_FORWARD_INTERVAL_MS,
  AUDIT_FORWARD_LOCK,
  AuditForwarder,
} from "../audit/forward/forwarder.js";
import { AUDIT_ANCHOR_INTERVAL_MS } from "../audit/anchor.js";
import { BUDGET_SWEEP_MS } from "../budgets/monitor.js";
import { NO_JOB_RUNS, trackerFor, type JobRunRecorder } from "../system-health/job-runs.js";
import type { AuditForwardingConfig } from "../audit/forward/config.js";
import { destinationsOf, sinksFor } from "../audit/forward/index.js";
import { forwardingSecrets } from "../audit/forward/redact.js";
import { AUDIT_PII_SWEEP_INTERVAL_MS, AuditPiiSweeper } from "../audit/pii-sweeper.js";
import { BreakGlassSweeper, sweepBreakGlass } from "../break-glass/sweeper.js";
import { notifyDrift } from "../connectors/drift-notify.js";
import { recheckProtocols, startProtocolRecheck } from "../connectors/protocol-recheck.js";
import {
  CONNECTOR_REFRESH_LEASE_KEY,
  CONNECTOR_REFRESH_LOCK,
  refreshAllConnectors,
  connectorRefreshLocks,
  startConnectorRefresh,
} from "../connectors/refresh.js";
import type { ServerDeps } from "../deps.js";
import { EgressBlockedRelay } from "../egress/blocked-relay.js";
import { resealTeamHeaders } from "../egress/header-store.js";
import { GIT_HEALTH_LOCK, GitHealthJob, runGitHealthPass } from "../git/health-job.js";
import { conversionDeps } from "../git/conversion/deps.js";
import { GitConversionSweep, sweepGitConversions } from "../git/conversion/job.js";
import { mirrorDeps } from "../git/mirror/deps.js";
import { teamBackupDeps } from "../routes/team-skill-backup.js";
import { sweepTeamBackups, TeamSkillBackupJob } from "../skills/team-backup/runner.js";
import { GIT_MIRROR_LOCK, GitMirrorJob, sweepGitMirrors } from "../git/mirror/job.js";
import { endSsoSessionsWhenOff, seedHelmProviders } from "../sso/providers.js";
import { notifySsoRequiredOff } from "../sso/required-notify.js";
import { ELICITATION_SWEEP_MS, sweepStrandedElicitations } from "../mcp/elicitation/sweep.js";
import { AGENT_QUESTION_SWEEP_MS, sweepStrandedQuestions } from "../agent-questions/sweep.js";
import { EgressRequestSweeper, sweepEgressRequestNotifications } from "../egress/request-notify.js";
import { seedGalleryAgents } from "../gallery/seed.js";
import { seedGitBuiltinConnector, seedKaijuBuiltinConnector } from "@kaiju/db";
import { seedBrandingDefaults } from "../branding/defaults.js";
import type { BifrostAdmin } from "../models/bifrost-admin.js";
import type { ModelsConfig } from "../models/config.js";
import { ModelGatewaySync } from "../models/sync.js";
import { NotificationEmailSweeper, sweepNotificationEmails } from "../notifications/email.js";
import { MEMORY_REMINDER_LOCK, MemoryReminderJob } from "../notifications/memory.js";
import { OFFBOARDING_SWEEP_LOCK } from "../offboarding/index.js";
import { RetentionJob } from "../retention/job.js";
import { createPgReconcileLock } from "../sandbox/reconcile-lock.js";
import { withPassLease } from "../pass-lease.js";
import { defaultSyncOnce, startDefaultSync } from "../skills/default-sync.js";
import { connectorSyncOnce, startConnectorSync } from "../connectors/skill-sync/run.js";
import { recomputeOnce, startSkillHashRecompute } from "../skills/hash-checks.js";
import { startKaijuSeed } from "../skills/kaiju-seed.js";
import { rescanOnce, startSkillRescan } from "../skills/rescan.js";
import {
  checkMounts,
  MOUNT_CHECK_LEASE_KEY,
  MOUNT_CHECK_LOCK,
  MOUNT_CHECK_MS,
  startMountCheck,
} from "../projects/mount-check.js";
import { ensureUsageSnapshot, startUsageSnapshots } from "../skills/usage-snapshot.js";
import type { TableSweepSettings } from "../retention/table-sweeps.js";
import { countBackgroundFailure, timeJob } from "@kaiju/telemetry";
import { DeletionNoticesJob, WORKSPACE_DELETION_NOTICES_LOCK } from "../workspace-deletion/job.js";
import { SMART_STARTERS_LOCK, SmartStartersJob } from "../smart-starters/job.js";
import { kubernetesStep } from "../workspace-deletion/kubernetes.js";
import type { KubeClient } from "../sandbox/kube.js";
import type { TeamNamespacePrefix } from "../sandbox/constants.js";
import {
  WORKSPACE_DELETION_LOCK,
  WorkspaceDeletionJob,
} from "../workspace-deletion/deletion-job.js";
import { objectStorageStep } from "../workspace-deletion/object-storage.js";
import { settlementStep } from "../workspace-deletion/settlement.js";
import { verifyStep } from "../workspace-deletion/verify.js";
import { expireSetupMode } from "../skills/quick-setup/mode.js";
import { ConnectorTaskPoller } from "../mcp/tasks/poller.js";

/** How often a run-out Skills Setup mode is switched off (KOBE-993). */
const SETUP_MODE_SWEEP_MS = 60_000;

const OFFBOARDING_SWEEP_MS = 10 * 60_000;
const LEARN_SWEEP_MS = 60_000;

/**
 * The server process's own start-up work (KOBE-422): what a server replica writes to Postgres
 * when it starts, with nobody signed in. `index.ts` starts these; `startup-seeds.db.test.ts` runs
 * one pass of each on a fresh database to prove that everything they write there is a startup
 * seed `kaiju restore` replaces (`@kaiju/db` STARTUP_SEEDED_ROWS). Jobs that need the sandbox
 * provider (team reconcile, hibernation, the pod reconciler, workspace collection, Orbit evals)
 * are in `startup/process-jobs.ts`: they act on teams' sandboxes, which a fresh site has none of.
 * {@link seedAtStart} runs before the jobs start; `processJobs` lists {@link serverJobs} among
 * the rest of the process's jobs (KOBE-709).
 */
export interface ProcessJob {
  readonly name: string;
  /** Starts the job's own schedule (its first pass now or soon); returns how to stop it. */
  start(): () => unknown;
}

export interface ServerJob extends ProcessJob {
  /** One pass now, as the schedule's would be (the start-up guard test). */
  once(): Promise<unknown>;
}

export interface ServerJobsOptions {
  readonly deps: ServerDeps;
  readonly logger: Logger;
  readonly auditForwarding: AuditForwardingConfig;
  readonly retention: {
    readonly hourUtc: number;
    readonly paused: boolean;
    readonly uploadOrphanHours: number;
    /** Table sweep periods (KOBE-741). */
    readonly sweeps?: TableSweepSettings;
  };
  readonly connectorRefreshSeconds: number;
  /** The background job record (KOBE-928, system-health spec §5.4); absent: nothing recorded. */
  readonly jobRuns?: JobRunRecorder;
  /** Hours of unfinished rescans before a skill version is suspended; 0 = never (review g79). */
  readonly skillRescanIncompleteSuspendHours?: number;
  /**
   * The Kubernetes step of Workspace deletions (KOBE-795): the server's Kubernetes client and
   * sandbox naming. Absent when sandboxes are not configured: no team namespace can exist.
   */
  readonly teamNamespaces?:
    | {
        readonly kube: Pick<KubeClient, "get" | "delete" | "list">;
        readonly prefix: TeamNamespacePrefix;
        readonly releaseNamespace: string;
      }
    | undefined;
  /** Bifrost config sync (KOBE-40): only with the chart's models settings. */
  readonly models?: { readonly config: ModelsConfig; readonly admin: BifrostAdmin } | undefined;
}

/** The start's seeds still at work: the Kaiju skills seed retries until it gets through. */
export interface StartSeeds {
  stop(): void;
}

/**
 * Work awaited before the server serves (and so before {@link serverJobs} start the Default
 * sync), at every start, so install and upgrade alike; idempotent, and a failure is logged and
 * never stops the server: the gallery (KOBE-87), the chart's branding defaults while their keys
 * are unset (KOBE-503), then the first attempt of Kaiju's own catalog
 * skills (KOBE-317, SK4: the former built-ins) from the package set the server ships. A failed
 * attempt (the object store or Postgres briefly away) is retried with backoff until it gets
 * through (review-317 S3); `stop` ends those retries.
 */
export async function seedAtStart(deps: ServerDeps, logger: Logger): Promise<StartSeeds> {
  await seedGalleryAgents(deps.database.db).catch((err: unknown) =>
    logger.error({ err }, "gallery agents could not be seeded"),
  );
  // The built-in Kaiju MCP connector row (KOBE-618/619): one row however many replicas start.
  await seedKaijuBuiltinConnector(deps.database.db)
    .then((seeded) => {
      if (seeded.outcome === "seeded" && seeded.fallback) {
        logger.warn(
          { name: seeded.name },
          "a connector named kaiju exists: the built-in Kaiju connector is kaiju-builtin",
        );
      } else if (seeded.outcome === "names_taken") {
        logger.error(
          "connectors named kaiju and kaiju-builtin exist: the built-in Kaiju connector is not available",
        );
      }
    })
    .catch((err: unknown) =>
      logger.error({ err }, "the built-in Kaiju connector could not be seeded"),
    );
  // The built-in git connector row (KOBE-762), apart from the Kaiju connector.
  await seedGitBuiltinConnector(deps.database.db)
    .then((seeded) => {
      if (seeded.outcome === "seeded" && seeded.fallback) {
        logger.warn(
          { name: seeded.name },
          "a connector named kaiju-git exists: the built-in git connector is kaiju-git-builtin",
        );
      } else if (seeded.outcome === "names_taken") {
        logger.error(
          "connectors named kaiju-git and kaiju-git-builtin exist: the git host tools are not available",
        );
      }
    })
    .catch((err: unknown) =>
      logger.error({ err }, "the built-in git connector could not be seeded"),
    );
  // The kill switch also ends the SSO sessions still in the database (review finding 6).
  await endSsoSessionsWhenOff(deps.database.db, deps.sso.settings)
    .then((ended) => {
      if (ended > 0) logger.info({ ended }, "single sign-on is off: SSO sessions ended");
    })
    .catch((err: unknown) => logger.error({ err }, "SSO sessions could not be ended"));
  // The chart's SSO providers (KOBE-626), `managed_by: helm`; no IdP is contacted here.
  await seedHelmProviders(deps.database.db, deps.sso.settings)
    .then((seeded) => {
      if (seeded.created.length + seeded.updated.length + seeded.retired.length > 0) {
        logger.info(
          { created: seeded.created, updated: seeded.updated, disabled: seeded.retired },
          "single sign-on providers from the chart applied",
        );
      }
      if (seeded.ssoRequiredTurnedOff && seeded.ssoRequiredReleasedBy !== undefined) {
        const reason = seeded.ssoRequiredReason ?? "last_provider";
        logger.warn(
          { slug: seeded.ssoRequiredReleasedBy, reason },
          reason === "last_provider"
            ? "the chart left no enabled single sign-on provider: Require single sign-on turned itself off"
            : "the chart left the Owner without a sign-in at an enabled provider: Require single sign-on turned itself off",
        );
        void notifySsoRequiredOff(
          { db: deps.database.db, mailer: deps.mailer, publicUrl: deps.publicUrl },
          seeded.ssoRequiredReleasedBy,
          reason,
        );
      }
      for (const slug of seeded.conflicts) {
        logger.error(
          { slug },
          "auth.sso.providers names a slug a Site console provider already uses: the chart's provider is not applied",
        );
      }
      for (const slug of seeded.locked) {
        logger.error(
          { slug },
          "auth.sso.providers changes the tenant, issuer or subject claim of a provider people have signed in with: the chart's provider is not applied",
        );
      }
      const missing = deps.sso.settings.helmProviders
        .map((p) => p.slug)
        .filter((slug) => !deps.sso.settings.helmSecrets.has(slug));
      if (missing.length > 0) {
        logger.error(
          { slugs: missing },
          "single sign-on providers from the chart have no client secret (clientSecretSecret not mounted)",
        );
      }
    })
    .catch((err: unknown) =>
      logger.error({ err }, "single sign-on providers from the chart could not be applied"),
    );
  await seedBrandingDefaults(deps.database.db, deps.brandingDefaults)
    .then((settings) => {
      if (settings.length > 0) logger.info({ settings }, "branding defaults seeded from the chart");
    })
    .catch((err: unknown) => logger.error({ err }, "branding defaults could not be seeded"));
  if (!deps.blobs) {
    logger.warn("no object storage (s3.*): Kaiju's catalog skills are not published");
    return { stop: () => undefined };
  }
  const kaiju = startKaijuSeed({ db: deps.database.db, blobs: deps.blobs, log: logger });
  await kaiju.first;
  return { stop: () => kaiju.stop() };
}

const lockFor = (o: ServerJobsOptions, name: string, what: string) =>
  createPgReconcileLock(
    o.deps.database.pool,
    (err) => o.logger.warn({ err }, `${what} lock connection problem`),
    name,
  );

/** The background job record's tracker for one job (KOBE-928); interval in ms. */
const track = (o: ServerJobsOptions, name: string, intervalMs: number) =>
  trackerFor(o.jobRuns ?? NO_JOB_RUNS, name, Math.max(1, Math.round(intervalMs / 1000)));

/** Each job as a value: built once, started or run once. */
function job(name: string, start: () => () => unknown, once: () => Promise<unknown>): ServerJob {
  return { name, start, once };
}

function auditJobs(o: ServerJobsOptions): ServerJob[] {
  const { deps } = o;
  const db = deps.database.db;
  const jobs: ServerJob[] = [
    // Audit chain head in the server log at startup and every 5 minutes (KOBE-15).
    job(
      "audit-anchor",
      () => {
        deps.auditAnchor.start(track(o, "audit-anchor", AUDIT_ANCHOR_INTERVAL_MS));
        return () => deps.auditAnchor.stop();
      },
      () => deps.auditAnchor.tick(),
    ),
  ];
  // Audit rows lose their client IP and user agent after the retention period (KOBE-17).
  const pii = new AuditPiiSweeper(db);
  jobs.push(
    job(
      "audit-pii",
      () => {
        pii.start(track(o, "audit-pii", AUDIT_PII_SWEEP_INTERVAL_MS));
        return () => pii.stop();
      },
      () => pii.runOnce(),
    ),
  );
  // Optional SIEM forwarding (syslog, OTLP; KOBE-19): one replica forwards at a time.
  if (destinationsOf(o.auditForwarding).length > 0) {
    const forwarder = new AuditForwarder({
      db,
      sinks: sinksFor(o.auditForwarding),
      lock: lockFor(o, AUDIT_FORWARD_LOCK, "audit forwarding"),
      log: o.logger,
      secrets: forwardingSecrets(o.auditForwarding),
    });
    jobs.push(
      job(
        "audit-forwarding",
        () => {
          forwarder.start(track(o, "audit-forwarding", AUDIT_FORWARD_INTERVAL_MS));
          return () => forwarder.stop();
        },
        () => forwarder.runOnce(),
      ),
    );
  }
  return jobs;
}

function sweepJobs(o: ServerJobsOptions): ServerJob[] {
  const { deps } = o;
  const db = deps.database.db;
  // Break-glass grants end at expires_at on their own; this records the end (KOBE-16).
  const breakGlass = new BreakGlassSweeper(deps);
  // Nightly retention (KOBE-18, D18); an advisory lock lets one replica run a pass.
  const retention = new RetentionJob({
    db,
    pool: deps.database.pool,
    blobs: deps.blobs,
    uploadOrphanHours: o.retention.uploadOrphanHours,
    ...(deps.uploads?.projectHistoryMaxCommits === undefined
      ? {}
      : { projectHistoryMaxCommits: deps.uploads.projectHistoryMaxCommits }),
    hourUtc: o.retention.hourUtc,
    paused: o.retention.paused,
    tableSweeps: o.retention.sweeps,
    logger: o.logger,
    ...(o.jobRuns ? { jobRuns: o.jobRuns } : {}),
  });
  // Request-access (KOBE-39) and scheduled-run (KOBE-179) emails: retries and leftovers.
  const egressRequests = new EgressRequestSweeper(deps);
  const notificationEmails = new NotificationEmailSweeper(deps);
  // Memory review reminders (KOBE-645): one replica sends what is due.
  const deletionNotices = new DeletionNoticesJob({
    db,
    runs: deps.runs,
    hibernator: deps.teamHibernator,
    mailer: deps.mailer,
    publicUrl: deps.publicUrl,
    log: o.logger,
    lock: lockFor(o, WORKSPACE_DELETION_NOTICES_LOCK, "workspace deletion notices"),
  });
  // Workspaces past their grace period are deleted table by table (KOBE-793), one replica at a time.
  const workspaceDeletion = new WorkspaceDeletionJob({
    db,
    runs: deps.runs,
    hibernator: deps.teamHibernator,
    log: o.logger,
    paused: o.retention.paused,
    mail: deps,
    // Step 12 (KOBE-794): the release queue, then the two team prefixes.
    laterSteps: {
      "object-storage": objectStorageStep({ db, blobs: deps.blobs, log: o.logger }),
      // Step 13 (KOBE-795): the namespace goes; polled every tick until it is gone.
      kubernetes: kubernetesStep(
        db,
        o.teamNamespaces ? { ...o.teamNamespaces, log: o.logger } : undefined,
        o.logger,
      ),
      // Step 14 (KOBE-796): Site proposals, Registry submissions, break-glass, mappings, pointers.
      settlement: settlementStep({ db, log: o.logger }),
      // Step 15 (KOBE-796): nothing left (rows, folders, namespace, gateway), then the tombstone.
      verify: verifyStep({
        db,
        blobs: deps.blobs,
        teamNamespaces: o.teamNamespaces,
        gateway: o.models?.admin,
        log: o.logger,
      }),
    },
    lock: lockFor(o, WORKSPACE_DELETION_LOCK, "workspace deletion"),
  });
  // Smart Starters (KOBE-894): each Workspace with the feature on is refreshed once a day.
  const smartStarters = new SmartStartersJob({
    db,
    starters: deps.smartStarters,
    lock: lockFor(o, SMART_STARTERS_LOCK, "smart starters"),
    logger: o.logger,
  });
  const memoryReminders = new MemoryReminderJob({
    db,
    lock: lockFor(o, MEMORY_REMINDER_LOCK, "memory reminders"),
    logger: o.logger,
  });
  return [
    job(
      "break-glass",
      () => {
        breakGlass.start();
        return () => breakGlass.stop();
      },
      () => sweepBreakGlass(deps),
    ),
    job(
      "retention",
      () => {
        retention.start();
        return () => retention.stop();
      },
      () => retention.tick(),
    ),
    ...connectorTaskJobs(o),
    // Pending approvals past their 1 h TTL whose waiting replica is gone (D29, KOBE-37).
    job(
      "approvals",
      () => {
        deps.approvals.start();
        return () => deps.approvals.stop();
      },
      () => deps.approvals.sweep(),
    ),
    // Connector input requests whose mcp-proxy replica stopped polling (KOBE-1025).
    job(
      "elicitations",
      () => {
        // KOBE-1156: the stop waits for the pass in flight (the pools end after the jobs stop).
        const pass = () =>
          sweepStrandedElicitations(deps.database.db).catch((err: unknown) => {
            countBackgroundFailure("elicitations");
            o.logger.error({ err }, "connector input request sweep failed");
          });
        return startPassInterval(ELICITATION_SWEEP_MS, pass);
      },
      () => sweepStrandedElicitations(deps.database.db),
    ),
    // Agent questions no poll touched for 2 minutes: their sandbox or replica is gone (KOBE-1169).
    job(
      "agent-questions",
      () => {
        const pass = () =>
          sweepStrandedQuestions(deps.database.db).catch((err: unknown) => {
            countBackgroundFailure("agent-questions");
            o.logger.error({ err }, "agent question sweep failed");
          });
        return startPassInterval(AGENT_QUESTION_SWEEP_MS, pass);
      },
      () => sweepStrandedQuestions(deps.database.db),
    ),
    // Budgets: spend hints from the model gateway and a sweep over every team (KOBE-42).
    job(
      "budgets",
      () => {
        // The budget sweep over every team keeps the spend roll-ups' alerts and stops current.
        deps.budgets.start(track(o, "budgets", BUDGET_SWEEP_MS));
        return () => undefined; // closed with the deps (deps.close)
      },
      () => deps.budgets.sweep(),
    ),
    job(
      "egress-requests",
      () => {
        egressRequests.start();
        return () => egressRequests.stop();
      },
      () => sweepEgressRequestNotifications(deps),
    ),
    job(
      "notification-emails",
      () => {
        notificationEmails.start();
        return () => notificationEmails.stop();
      },
      () => sweepNotificationEmails(deps),
    ),
    job(
      "memory-reminders",
      () => {
        memoryReminders.start();
        return () => memoryReminders.stop();
      },
      () => memoryReminders.runOnce(),
    ),
    job(
      "smart-starters",
      () => {
        smartStarters.start();
        return () => smartStarters.stop();
      },
      () => smartStarters.runOnce(),
    ),
    // A Workspace pending deletion (KOBE-790): its members' notices (approval, 7 days, 1 day) and
    // a repeat of the approval's stops, one replica at a time.
    job(
      "workspace-deletion-notices",
      () => {
        deletionNotices.start();
        return () => deletionNotices.stop();
      },
      () => deletionNotices.runOnce(),
    ),
    job(
      "workspace-deletion",
      () => {
        workspaceDeletion.start();
        return () => workspaceDeletion.stop();
      },
      () => workspaceDeletion.runOnce(),
    ),
    // Project and shared folder files in members' workspaces (KOBE-1208, AT8): what failed on this
    // replica is tried again, and one replica per interval checks the next members.
    job(
      "project-mounts-check",
      () =>
        startMountCheck({
          db,
          mounts: deps.projectMounts,
          lock: withPassLease(lockFor(o, MOUNT_CHECK_LOCK, "project files check"), {
            pool: deps.database.pool,
            key: MOUNT_CHECK_LEASE_KEY,
            intervalMs: MOUNT_CHECK_MS,
          }),
          log: o.logger,
        }),
      () => checkMounts({ db, mounts: deps.projectMounts, log: o.logger }),
    ),
    // Learning passes a stopped server left running are failed (KOBE-393; Retry offered): at
    // start and every minute, once they are past MEMORY_PASS_MAX_MS. Idempotent on every replica.
    job(
      "memory-learn-sweep",
      () => {
        let current: Promise<unknown> = Promise.resolve();
        const sweep = () => {
          current = timeJob("memory-learn-sweep", () => deps.learningPasses.sweep()).catch(
            (err: unknown) => o.logger.warn({ err }, "learning pass sweep failed"),
          );
        };
        sweep();
        const timer = setInterval(sweep, LEARN_SWEEP_MS);
        timer.unref();
        return () => {
          clearInterval(timer);
          return current;
        };
      },
      () => deps.learningPasses.sweep(),
    ),
  ];
}

function siteJobs(o: ServerJobsOptions): ServerJob[] {
  const { deps } = o;
  const db = deps.database.db;
  // Blocked egress attempts → `egress.blocked` run events (KOBE-38); every replica listens.
  const relay = new EgressBlockedRelay({ db, listen: deps.listen });
  const jobs: ServerJob[] = [
    job(
      "egress-blocked",
      () => {
        relay.start();
        return () => relay.close();
      },
      () => relay.sweep(),
    ),
    // Departures missed, volumes deleted 30 days after a member left (KOBE-28, D12). Start it after
    // `deps.offboarding.setProvider(...)` where a sandbox provider exists (startup/server.ts does).
    job(
      "offboarding",
      () =>
        deps.offboarding.start({
          lock: lockFor(o, OFFBOARDING_SWEEP_LOCK, "offboarding sweep"),
          everyMs: OFFBOARDING_SWEEP_MS,
        }),
      () => deps.offboarding.sweep(),
    ),
  ];
  // Connector tool drift (KOBE-102, D27): re-probe pinned connectors, one replica at a time.
  const afterPass = () => notifyDrift({ db, mailer: deps.mailer, publicUrl: deps.publicUrl });
  jobs.push(
    job(
      "connector-refresh",
      () =>
        startConnectorRefresh({
          track: track(o, "connector-refresh", o.connectorRefreshSeconds * 1000),
          db,
          prober: deps.connectorProbe,
          // One replica refreshes per interval (KOBE-1087, KOBE-528's open item).
          lock: withPassLease(lockFor(o, CONNECTOR_REFRESH_LOCK, "connector refresh"), {
            pool: deps.database.pool,
            key: CONNECTOR_REFRESH_LEASE_KEY,
            intervalMs: o.connectorRefreshSeconds * 1000,
          }),
          intervalMs: o.connectorRefreshSeconds * 1000,
          logger: o.logger,
          envelope: deps.envelope,
          // pinned_by's OAuth token is refreshed through this process's gate (KOBE-784).
          oauthRefresh: deps.mcp.oauthRefresh,
          connectorLock: connectorRefreshLocks(deps.database.pool),
          afterPass,
        }),
      async () => {
        await refreshAllConnectors(db, deps.connectorProbe, o.logger, {
          envelope: deps.envelope,
          connectorLock: connectorRefreshLocks(deps.database.pool),
        });
        await afterPass();
      },
    ),
  );
  // Connectors a call found speaking another MCP protocol (KOBE-1012): re-probed soon, each
  // under its own refresh lock (any replica; claiming clears the flag).
  const recheckDeps = {
    db,
    prober: deps.connectorProbe,
    logger: o.logger,
    refresh: {
      envelope: deps.envelope,
      oauthRefresh: deps.mcp.oauthRefresh,
      connectorLock: connectorRefreshLocks(deps.database.pool),
    },
    afterTick: afterPass,
  };
  jobs.push(
    job(
      "connector-protocol-recheck",
      () => startProtocolRecheck(recheckDeps),
      () => recheckProtocols(db, deps.connectorProbe, o.logger, recheckDeps.refresh),
    ),
  );
  // Workspace git connections (KOBE-760): health re-probes and token-expiry notices, one replica.
  const gitHealthDeps = {
    db,
    envelope: deps.envelope,
    net: deps.gitHostNet,
    mailer: deps.mailer,
    publicUrl: deps.publicUrl,
    logger: o.logger,
  };
  const gitHealth = new GitHealthJob(gitHealthDeps, lockFor(o, GIT_HEALTH_LOCK, "git health"));
  jobs.push(
    job(
      "git-health",
      () => {
        gitHealth.start();
        return () => gitHealth.stop();
      },
      () => runGitHealthPass(gitHealthDeps),
    ),
  );
  // Convert to repo (KOBE-765): attempts a restarted or crashed replica left running resume here.
  const conversions = { ...conversionDeps(deps), log: o.logger };
  const conversionSweep = new GitConversionSweep(conversions);
  jobs.push(
    job(
      "git-conversion-resume",
      () => {
        conversionSweep.start();
        return () => conversionSweep.stop();
      },
      () => sweepGitConversions(conversions),
    ),
  );
  // Repo mirror (KOBE-766): refreshes due Repos (timer, pushes, opens), one replica at a time.
  const mirror = { ...mirrorDeps(deps), log: o.logger };
  const mirrorJob = new GitMirrorJob(mirror, lockFor(o, GIT_MIRROR_LOCK, "git mirror"));
  jobs.push(
    job(
      "git-mirror",
      () => {
        mirrorJob.start();
        return () => mirrorJob.stop();
      },
      () => sweepGitMirrors(mirror),
    ),
  );
  // A Workspace's own skills to the repository its admin chose (KOBE-1194), one push each at a time.
  const teamBackup = { ...teamBackupDeps(deps), log: o.logger };
  const backupJob = new TeamSkillBackupJob(teamBackup);
  jobs.push(
    job(
      "team-skill-backup",
      () => {
        backupJob.start();
        return () => backupJob.stop();
      },
      () => sweepTeamBackups(teamBackup),
    ),
  );
  // Header values sealed with a previous header secret are re-sealed with the current one.
  const box = deps.egressHeaders;
  if (box) {
    const reseal = () =>
      resealTeamHeaders(db, box)
        .then((n) => {
          if (n > 0) o.logger.info({ domains: n }, "egress header values re-sealed");
        })
        .catch((err: unknown) => {
          countBackgroundFailure("egress-header-reseal");
          o.logger.error({ err }, "egress header re-seal failed");
        });
    jobs.push(
      job(
        "egress-header-reseal",
        () => {
          const pass = reseal();
          return () => pass;
        },
        reseal,
      ),
    );
  }
  return jobs;
}

function modelJobs(o: ServerJobsOptions): ServerJob[] {
  if (!o.models) return [];
  const { config, admin } = o.models;
  // KOBE-1144: the one-off image input backfill, after a synced pass, until it is done.
  let imageBackfillDone = false;
  // Bifrost config sync (KOBE-40): every replica listens; one leads and reconciles.
  const sync = new ModelGatewaySync({
    db: o.deps.database.db,
    listen: o.deps.listen,
    admin,
    providerKeys: new SecretBox(config.providerKeySecrets, PROVIDER_KEY_PURPOSE),
    virtualKeys: new SecretBox(config.virtualKeySecrets, VIRTUAL_KEY_PURPOSE),
    // Own HKDF purpose: the fingerprint secret never equals a sealing key.
    fingerprintSecret: deriveKey(
      config.providerKeySecrets[0] ?? "",
      KEY_FINGERPRINT_PURPOSE,
    ).toString("hex"),
    intervalMs: config.syncIntervalMs,
    logger: o.logger,
    ...(config.localEmbedding ? { localEmbedding: config.localEmbedding } : {}),
    afterPass: async () => {
      if (imageBackfillDone) return;
      const result = await backfillImageInput(o.deps.database.db, admin, o.logger);
      imageBackfillDone = result.done;
    },
  });
  return [
    job(
      "model-gateway-sync",
      () => {
        sync.start();
        return () => sync.close();
      },
      () => sync.runOnce(),
    ),
  ];
}

function skillJobs(o: ServerJobsOptions): ServerJob[] {
  const { deps } = o;
  const log = o.logger;
  const notify = { mailer: deps.mailer, publicUrl: deps.publicUrl };
  // Default sync jobs (KOBE-314, SK8): queued by Default tag changes (and the Kaiju skills seed),
  // run one at a time by the replica holding the lease; checked every 10 s, resumed after a crash.
  const sync = { database: deps.database, log, ...notify };
  const jobs: ServerJob[] = [
    job(
      "skill-default-sync",
      () => startDefaultSync(sync),
      () => defaultSyncOnce(sync),
    ),
    // Connector syncs (KOBE-1019, MS-2): a connector's approved skills follow it into every
    // Workspace that has it on; same lease-and-cursor shape as the Default sync.
    job(
      "connector-skill-sync",
      () => startConnectorSync({ database: deps.database, log }),
      () => connectorSyncOnce({ database: deps.database, log }),
    ),
    // Catalog usage aggregates (KOBE-339, SK26): once per closed 30-day window, one replica
    // under an advisory lock; checked at start and hourly.
    job(
      "skill-usage-snapshot",
      () => startUsageSnapshots({ db: deps.database.db, pool: deps.database.pool, log }),
      () => ensureUsageSnapshot({ db: deps.database.db, pool: deps.database.pool }),
    ),
    // Skills Setup mode (KOBE-993, QS-7): switched off, audited once (system), when its 7 days
    // run out; checked every minute on every replica (the delete decides which one audits).
    job(
      "skills-setup-mode-expiry",
      () => {
        let current: Promise<unknown> = Promise.resolve();
        const sweep = () => {
          current = expireSetupMode(deps.database.db).catch((err: unknown) => {
            countBackgroundFailure("skills-setup-mode-expiry");
            log.warn({ err }, "skills setup mode expiry failed");
          });
        };
        sweep();
        const timer = setInterval(sweep, SETUP_MODE_SWEEP_MS);
        timer.unref();
        return () => {
          clearInterval(timer);
          return current;
        };
      },
      () => expireSetupMode(deps.database.db),
    ),
  ];
  const blobs = deps.blobs;
  if (!blobs) return jobs;
  // Stored skill hashes against the package contract (KOBE-310): at start and every 10 minutes,
  // one replica at a time; only hashes not recorded yet, so a quick no-op once caught up.
  const hashes = { database: deps.database, blobs, log };
  // Rescans on a scanner rule-set change (KOBE-313, SK32): once per rule set, one replica at a time.
  const rescan = {
    database: deps.database,
    blobs,
    log,
    ...notify,
    ...(o.skillRescanIncompleteSuspendHours === undefined
      ? {}
      : { incompleteSuspendAfterMs: o.skillRescanIncompleteSuspendHours * 3600_000 }),
  };
  jobs.push(
    job(
      "skill-hash-recompute",
      () => startSkillHashRecompute(hashes),
      () => recomputeOnce(hashes),
    ),
    job(
      "skill-rescan",
      () => startSkillRescan(rescan),
      () => rescanOnce(rescan),
    ),
  );
  return jobs;
}

/**
 * Parked connector tasks (KOBE-987, TK-1): every replica polls; a lease per task keeps two from
 * working on one. Only where the MCP proxy's task route is configured.
 */
function connectorTaskJobs(o: ServerJobsOptions): ServerJob[] {
  const { deps } = o;
  const caller = deps.taskCaller;
  if (caller === undefined) return [];
  const poller = new ConnectorTaskPoller({
    db: deps.database.db,
    caller,
    reveal: (teamId, userId, connectorId) => deps.mcp.revealForMember(teamId, userId, connectorId),
    runs: deps.runs,
    log: o.logger.child({ component: "connector-tasks" }),
  });
  return [
    job(
      "connector-tasks",
      () => {
        poller.start();
        return () => poller.stop();
      },
      () => poller.tick(),
    ),
  ];
}

/** Every start-up job of a server replica, in start order. */
export function serverJobs(o: ServerJobsOptions): ServerJob[] {
  return [...auditJobs(o), ...sweepJobs(o), ...siteJobs(o), ...modelJobs(o), ...skillJobs(o)];
}

/**
 * Starts the jobs in order; returns one function that stops them all (each stop is called in the
 * same order without waiting for the one before, then all are awaited). A stop may return a
 * promise (a pass in flight ending, KOBE-709); with `stopTimeoutMs` one that takes longer is
 * logged and no longer waited for. A job that fails to stop (a held advisory lock, a hung
 * connection) is logged with its name and never stops the others.
 */
export function startServerJobs(
  jobs: readonly ProcessJob[],
  log: Pick<Logger, "warn"> = rootLogger,
  stopTimeoutMs?: number,
): () => Promise<void> {
  const stops = jobs.map((j) => ({ name: j.name, stop: j.start() }));
  return async () => {
    await Promise.all(
      stops.map(async ({ name, stop }) => {
        let timer: NodeJS.Timeout | undefined;
        try {
          const stopped = Promise.resolve(stop()).then(() => true);
          const late =
            stopTimeoutMs === undefined
              ? new Promise<never>(() => undefined)
              : new Promise<false>((resolve) => {
                  timer = setTimeout(() => resolve(false), stopTimeoutMs);
                  timer.unref();
                });
          if (!(await Promise.race([stopped, late]))) {
            log.warn({ job: name, timeoutMs: stopTimeoutMs }, "server job did not stop in time");
          }
        } catch (err) {
          log.warn({ err, job: name }, "server job failed to stop");
        } finally {
          clearTimeout(timer);
        }
      }),
    );
  };
}
