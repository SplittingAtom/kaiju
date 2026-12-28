import { legacyEnv, type LegacyEnvWarn } from "@kaiju/protocol/legacy-env";
import { logger } from "./logger.js";
import {
  APP_IDLE_IN_TRANSACTION_TIMEOUT_MS,
  APP_STATEMENT_TIMEOUT_MS,
  DEFAULT_POOL_MAX,
} from "@kaiju/db";
import { STREAM_POOL_MAX } from "./event-stream/read.js";
import { z } from "zod";
import { parseThresholds, type SystemHealthThresholds } from "./system-health/thresholds.js";
import { loadAuditForwardingConfig, type AuditForwardingConfig } from "./audit/forward/config.js";
import { brandingDefaultsSchema, type BrandingDefaults } from "./branding/defaults-config.js";
import { smtpSchema, type SmtpConfig } from "./mail/config.js";
import { parseModelTokenDefaults, type ModelTokenDefaults } from "./models/token-limits.js";
import {
  DEFAULT_TABLE_SWEEPS,
  SWEEP_LIMITS,
  type TableSweepSettings,
} from "./retention/table-sweeps.js";

/** A table sweep's period (KOBE-741): a whole number within `limits`, or 0 for off (null). */
function sweepPeriod(
  name: string,
  fallback: number | null,
  limits: { readonly min: number; readonly max: number },
) {
  const range = `${name} must be 0 (off) or between ${limits.min} and ${limits.max}`;
  // Unset or empty means the default; only an explicit 0 turns the sweep off.
  return z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.coerce
      .number({ error: `${name} must be a number` })
      .int(`${name} must be an integer`)
      .refine((v) => v === 0 || (v >= limits.min && v <= limits.max), range)
      .default(fallback ?? 0)
      .transform((v) => (v === 0 ? null : v)),
  );
}

/**
 * The keys callers present to the server's internal listener. Each names its caller, so no two
 * may be equal (KOBE-932): a direct caller's key equal to the egress proxy's (relay) key would
 * hand the relay caller the collector's auth headers. The MCP routes key is the server's own key
 * towards the proxy (it defaults to the MCP proxy's key), so it is not one of them.
 */
const INTERNAL_CALLER_KEYS = [
  "KAIJU_MCP_PROXY_INTERNAL_KEY",
  "KAIJU_EGRESS_PROXY_INTERNAL_KEY",
  "KAIJU_MODEL_GATEWAY_INTERNAL_KEY",
  "KAIJU_SCHEDULER_INTERNAL_KEY",
] as const;

function distinctInternalKeys(
  env: Partial<Record<(typeof INTERNAL_CALLER_KEYS)[number], string | undefined>>,
  ctx: z.RefinementCtx,
): void {
  INTERNAL_CALLER_KEYS.forEach((a, i) => {
    for (const b of INTERNAL_CALLER_KEYS.slice(i + 1)) {
      const value = env[a];
      if (value !== undefined && value === env[b]) {
        // Names only, never the value.
        ctx.addIssue({ code: "custom", path: [b], message: `${a} and ${b} must differ` });
      }
    }
  });
}

const configSchema = z
  .object({
    PORT: z.coerce
      .number({ error: "PORT must be a number" })
      .int("PORT must be an integer")
      .min(1, "PORT must be between 1 and 65535")
      .max(65535, "PORT must be between 1 and 65535")
      .default(8080),
    // One image, two processes: the API server and the Postgres-leased scheduler (spec D32).
    KAIJU_PROCESS: z
      .enum(["server", "scheduler"], { error: "KAIJU_PROCESS must be server or scheduler" })
      .default("server"),
    // App-role connection (never the owner); team data is reachable only through withTeam().
    KAIJU_DATABASE_URL: z.url({
      protocol: /^postgres(ql)?$/,
      error: "KAIJU_DATABASE_URL must be a postgres:// URL",
    }),
    // RuntimeClass sandboxes run under; the isolation gate verifies its handler (spec D4). Unset
    // keeps the server up with agents disabled, so the admin console can show the fix.
    KAIJU_RUNTIME_CLASS: z
      .string()
      .trim()
      .transform((v) => (v === "" ? undefined : v))
      .pipe(
        z
          .string()
          .max(253)
          .regex(
            /^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/,
            "KAIJU_RUNTIME_CLASS must be a RuntimeClass name",
          )
          .optional(),
      )
      .optional(),
    // Published versions per agent (KOBE-46): versions are immutable and never deleted by the app.
    KAIJU_AGENT_MAX_VERSIONS: z.coerce
      .number({ error: "KAIJU_AGENT_MAX_VERSIONS must be a number" })
      .int("KAIJU_AGENT_MAX_VERSIONS must be an integer")
      .min(1, "KAIJU_AGENT_MAX_VERSIONS must be between 1 and 100000")
      .max(100_000, "KAIJU_AGENT_MAX_VERSIONS must be between 1 and 100000")
      .default(1000),
    // Keep-alive of the user-facing listener (KOBE-1155): longer than the ingress proxy keeps a
    // pooled connection idle (Traefik: 90 s), so the proxy never reuses one Node is closing.
    KAIJU_HTTP_KEEP_ALIVE_SECONDS: z.coerce
      .number({ error: "KAIJU_HTTP_KEEP_ALIVE_SECONDS must be a number" })
      .int("KAIJU_HTTP_KEEP_ALIVE_SECONDS must be an integer")
      .min(1, "KAIJU_HTTP_KEEP_ALIVE_SECONDS must be between 1 and 3600")
      .max(3600, "KAIJU_HTTP_KEEP_ALIVE_SECONDS must be between 1 and 3600")
      .default(95),
    // Internal listener (KOBE-58): the MCP proxy's policy re-check. Only with the proxy's key.
    KAIJU_INTERNAL_PORT: z.coerce
      .number({ error: "KAIJU_INTERNAL_PORT must be a number" })
      .int("KAIJU_INTERNAL_PORT must be an integer")
      .min(1, "KAIJU_INTERNAL_PORT must be between 1 and 65535")
      .max(65535, "KAIJU_INTERNAL_PORT must be between 1 and 65535")
      .default(8082),
    KAIJU_MCP_PROXY_INTERNAL_KEY: z
      .string()
      .min(32, "KAIJU_MCP_PROXY_INTERNAL_KEY must be at least 32 characters")
      .optional(),
    // The key the egress proxy presents for git decisions (KOBE-763) on the internal listener.
    // Unset: git smart-HTTP from sandboxes gets no credential.
    KAIJU_EGRESS_PROXY_INTERNAL_KEY: z
      .string()
      .transform((v) => (v === "" ? undefined : v))
      .pipe(
        z
          .string()
          .min(32, "KAIJU_EGRESS_PROXY_INTERNAL_KEY must be at least 32 characters")
          .optional(),
      )
      .optional(),
    // The key the model gateway presents to ask the tracing configuration (KOBE-643).
    KAIJU_MODEL_GATEWAY_INTERNAL_KEY: z
      .string()
      .transform((v) => (v === "" ? undefined : v))
      .pipe(
        z
          .string()
          .min(32, "KAIJU_MODEL_GATEWAY_INTERNAL_KEY must be at least 32 characters")
          .optional(),
      )
      .optional(),
    // The key the scheduler presents to ask the tracing configuration (KOBE-932).
    KAIJU_SCHEDULER_INTERNAL_KEY: z
      .string()
      .transform((v) => (v === "" ? undefined : v))
      .pipe(
        z
          .string()
          .min(32, "KAIJU_SCHEDULER_INTERNAL_KEY must be at least 32 characters")
          .optional(),
      )
      .optional(),
    // What the server presents to the MCP proxy's internal routes (probe, app calls; KOBE-693),
    // separate from the key above, which the proxy presents here. Empty or unset (an operator's
    // Secret without the second key): the key above serves both ways.
    KAIJU_MCP_PROXY_ROUTES_KEY: z
      .string()
      .transform((v) => (v === "" ? undefined : v))
      .pipe(
        z.string().min(32, "KAIJU_MCP_PROXY_ROUTES_KEY must be at least 32 characters").optional(),
      )
      .optional(),
    // The MCP proxy's internal routes (KOBE-101 probe, KOBE-436 app calls; their own port since
    // KOBE-693), with the routes key. Unset: no pinning.
    KAIJU_MCP_PROXY_URL: z
      .url({ protocol: /^https?$/, error: "KAIJU_MCP_PROXY_URL must be an http(s) URL" })
      .optional(),
    // The model gateway's in-cluster address for the server's own calls (KOBE-219 auto-titles).
    // Unset: no server calls. A plain origin: the server-call token must not go anywhere else.
    KAIJU_MODEL_GATEWAY_URL: z
      .url({ protocol: /^https?$/, error: "KAIJU_MODEL_GATEWAY_URL must be an http(s) URL" })
      .refine((u) => {
        const url = new URL(u);
        return url.username === "" && url.password === "" && url.search === "" && url.hash === "";
      }, "KAIJU_MODEL_GATEWAY_URL must be a plain origin without credentials")
      .optional(),
    // KOBE-1119 (CR-6): the chart's hard ceiling on one connector resource read, in MiB; the Site
    // setting (default 4) can be raised to it, never past it. mcp-proxy buffers reads up to it.
    KAIJU_MCP_RESOURCE_READ_CEILING_MIB: z.coerce
      .number({ error: "KAIJU_MCP_RESOURCE_READ_CEILING_MIB must be a number" })
      .int("KAIJU_MCP_RESOURCE_READ_CEILING_MIB must be an integer")
      .min(1, "KAIJU_MCP_RESOURCE_READ_CEILING_MIB must be between 1 and 64")
      .max(64, "KAIJU_MCP_RESOURCE_READ_CEILING_MIB must be between 1 and 64")
      .default(16),
    // UTC hour the nightly retention pass runs in (KOBE-18, D18).
    KAIJU_RETENTION_HOUR_UTC: z.coerce
      .number({ error: "KAIJU_RETENTION_HOUR_UTC must be a number" })
      .int("KAIJU_RETENTION_HOUR_UTC must be an integer")
      .min(0, "KAIJU_RETENTION_HOUR_UTC must be between 0 and 23")
      .max(23, "KAIJU_RETENTION_HOUR_UTC must be between 0 and 23")
      .default(3),
    // Pauses the nightly retention pass (KOBE-243); set after restoring the database from an older
    // backup, until the bucket is reconciled (docs/backup-restore.md).
    KAIJU_RETENTION_PAUSED: z
      .enum(["true", "false"], { error: "KAIJU_RETENTION_PAUSED must be true or false" })
      .default("false")
      .transform((v) => v === "true"),
    // Table sweeps of the nightly retention pass (KOBE-741): how long each table keeps its rows;
    // 0 turns that sweep off. Chart `retention.sweeps`.
    KAIJU_RETENTION_EVENTS_DAYS: sweepPeriod(
      "KAIJU_RETENTION_EVENTS_DAYS",
      DEFAULT_TABLE_SWEEPS.eventsDays,
      SWEEP_LIMITS.eventsDays,
    ),
    KAIJU_RETENTION_READ_NOTIFICATIONS_DAYS: sweepPeriod(
      "KAIJU_RETENTION_READ_NOTIFICATIONS_DAYS",
      DEFAULT_TABLE_SWEEPS.readNotificationsDays,
      SWEEP_LIMITS.readNotificationsDays,
    ),
    KAIJU_RETENTION_RUN_USAGE_MONTHS: sweepPeriod(
      "KAIJU_RETENTION_RUN_USAGE_MONTHS",
      DEFAULT_TABLE_SWEEPS.runUsageMonths,
      SWEEP_LIMITS.runUsageMonths,
    ),
    KAIJU_RETENTION_EVAL_HISTORY_MONTHS: sweepPeriod(
      "KAIJU_RETENTION_EVAL_HISTORY_MONTHS",
      DEFAULT_TABLE_SWEEPS.evalHistoryMonths,
      SWEEP_LIMITS.evalHistoryMonths,
    ),
    // App-role connection timeouts (KOBE-732); 0 turns one off. Defaults in @kaiju/db (client.ts).
    KAIJU_DB_STATEMENT_TIMEOUT_MS: z.coerce
      .number({ error: "KAIJU_DB_STATEMENT_TIMEOUT_MS must be a number" })
      .int("KAIJU_DB_STATEMENT_TIMEOUT_MS must be an integer")
      .min(0, "KAIJU_DB_STATEMENT_TIMEOUT_MS must be 0 or more")
      .default(APP_STATEMENT_TIMEOUT_MS),
    KAIJU_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: z.coerce
      .number({ error: "KAIJU_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS must be a number" })
      .int("KAIJU_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS must be an integer")
      .min(0, "KAIJU_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS must be 0 or more")
      .default(APP_IDLE_IN_TRANSACTION_TIMEOUT_MS),
    // Connection budget (KOBE-736): pool sizes per pod and, for the start-up check, the replica
    // count and the other components' connections the chart computes.
    KAIJU_DB_POOL_MAX: poolSize("KAIJU_DB_POOL_MAX", 200, DEFAULT_POOL_MAX),
    KAIJU_DB_STREAM_POOL_MAX: poolSize("KAIJU_DB_STREAM_POOL_MAX", 100, STREAM_POOL_MAX),
    KAIJU_DB_BUDGET_SERVER_REPLICAS: z.coerce
      .number({ error: "KAIJU_DB_BUDGET_SERVER_REPLICAS must be a number" })
      .int("KAIJU_DB_BUDGET_SERVER_REPLICAS must be an integer")
      .min(1, "KAIJU_DB_BUDGET_SERVER_REPLICAS must be 1 or more")
      .optional(),
    KAIJU_DB_BUDGET_PEER_CONNECTIONS: z.coerce
      .number({ error: "KAIJU_DB_BUDGET_PEER_CONNECTIONS must be a number" })
      .int("KAIJU_DB_BUDGET_PEER_CONNECTIONS must be an integer")
      .min(0, "KAIJU_DB_BUDGET_PEER_CONNECTIONS must be 0 or more")
      .optional(),
    // System health (KOBE-928): the thresholds override from the chart's systemHealth.thresholds
    // (one JSON object, validated by parseThresholds) and the optional Prometheus the checks may
    // query (spec §5.2; read by SH-2's checks).
    KAIJU_SYSTEM_HEALTH_THRESHOLDS: z.string().optional(),
    KAIJU_SYSTEM_HEALTH_PROMETHEUS_URL: z
      .url({ error: "KAIJU_SYSTEM_HEALTH_PROMETHEUS_URL must be an http(s) URL" })
      .refine(
        (u) => /^https?:\/\//.test(u),
        "KAIJU_SYSTEM_HEALTH_PROMETHEUS_URL must be an http(s) URL",
      )
      .optional()
      .or(z.literal("").transform(() => undefined)),
    KAIJU_SYSTEM_HEALTH_PROMETHEUS_TOKEN: z.string().optional(),
    // KOBE-929: Longhorn's namespace when systemHealth.longhorn.enabled (unset: the check is off).
    KAIJU_SYSTEM_HEALTH_LONGHORN_NAMESPACE: z
      .string()
      .regex(
        /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/,
        "KAIJU_SYSTEM_HEALTH_LONGHORN_NAMESPACE must be a namespace name",
      )
      .optional()
      .or(z.literal("").transform(() => undefined)),
    // The chart's CNPG cluster (KOBE-930), set with postgres.mode=cnpg and systemHealth.cnpg.enabled:
    // the pg_replication and backup_age checks read it (and its Backups) in the release namespace.
    KAIJU_SYSTEM_HEALTH_CNPG_CLUSTER: z
      .string()
      .regex(
        /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/,
        "KAIJU_SYSTEM_HEALTH_CNPG_CLUSTER must be a Kubernetes name",
      )
      .optional()
      .or(z.literal("").transform(() => undefined)),
    // KOBE-966: `<namespace>/<claim>` of an external Postgres' volume in this cluster, for the
    // pg_disk check (Prometheus kubelet volume stats); the bundled CNPG cluster needs none.
    KAIJU_SYSTEM_HEALTH_PG_VOLUME: z
      .string()
      .regex(
        /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?\/[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/,
        "KAIJU_SYSTEM_HEALTH_PG_VOLUME must be <namespace>/<claim> (Kubernetes names)",
      )
      .optional()
      .or(z.literal("").transform(() => undefined)),
    // KOBE-931: the test-only threshold override of the System health page (chart
    // systemHealth.testOverrides.enabled; test installs only, off by default).
    KAIJU_SYSTEM_HEALTH_TEST_OVERRIDES: z
      .enum(["true", "false", ""])
      .optional()
      .transform((v) => v === "true"),
    // Seconds between reconciles of every team namespace's managed objects (KOBE-115); 0 turns the
    // interval off (the run at server start stays).
    KAIJU_TEAM_RECONCILE_SECONDS: z.coerce
      .number({ error: "KAIJU_TEAM_RECONCILE_SECONDS must be a number" })
      .int("KAIJU_TEAM_RECONCILE_SECONDS must be an integer")
      .refine(
        (n) => n === 0 || (n >= 30 && n <= 86_400),
        "KAIJU_TEAM_RECONCILE_SECONDS must be 0 or between 30 and 86400",
      )
      .default(300),
    // Hours a skill version's rescan under a new scanner rule set may keep not finishing before the
    // version is suspended (review g79); 0 = never.
    KAIJU_SKILL_RESCAN_INCOMPLETE_SUSPEND_HOURS: z.coerce
      .number({ error: "KAIJU_SKILL_RESCAN_INCOMPLETE_SUSPEND_HOURS must be a number" })
      .int("KAIJU_SKILL_RESCAN_INCOMPLETE_SUSPEND_HOURS must be an integer")
      .min(0, "KAIJU_SKILL_RESCAN_INCOMPLETE_SUSPEND_HOURS must be 0 or more")
      .max(8760, "KAIJU_SKILL_RESCAN_INCOMPLETE_SUSPEND_HOURS must be at most 8760")
      .default(24),
    // Seconds between re-probes of every pinned connector for tool drift (KOBE-102); 0 = never.
    KAIJU_CONNECTOR_REFRESH_SECONDS: z.coerce
      .number({ error: "KAIJU_CONNECTOR_REFRESH_SECONDS must be a number" })
      .int("KAIJU_CONNECTOR_REFRESH_SECONDS must be an integer")
      .refine(
        (n) => n === 0 || (n >= 60 && n <= 86_400),
        "KAIJU_CONNECTOR_REFRESH_SECONDS must be 0 or between 60 and 86400",
      )
      .default(3600),
    // Scheduler runner (KOBE-174): seconds between scans for due schedules.
    KAIJU_SCHEDULER_TICK_SECONDS: z.coerce
      .number({ error: "KAIJU_SCHEDULER_TICK_SECONDS must be a number" })
      .int("KAIJU_SCHEDULER_TICK_SECONDS must be an integer")
      .min(5, "KAIJU_SCHEDULER_TICK_SECONDS must be between 5 and 3600")
      .max(3600, "KAIJU_SCHEDULER_TICK_SECONDS must be between 5 and 3600")
      .default(15),
    // Scheduler runner: how late an occurrence may still fire after downtime (older ones are skipped).
    KAIJU_SCHEDULER_GRACE_MINUTES: z.coerce
      .number({ error: "KAIJU_SCHEDULER_GRACE_MINUTES must be a number" })
      .int("KAIJU_SCHEDULER_GRACE_MINUTES must be an integer")
      .min(1, "KAIJU_SCHEDULER_GRACE_MINUTES must be between 1 and 1440")
      .max(1440, "KAIJU_SCHEDULER_GRACE_MINUTES must be between 1 and 1440")
      .default(60),
    // Lifetime of sandbox session tokens (15 min, packages/session-token). Shorter only so the e2e
    // can run a real Pi past a token rotation (KOBE-241); the MCP proxy's expired-token cap stays
    // at twice the default.
    KAIJU_SESSION_TOKEN_TTL_SECONDS: z.coerce
      .number({ error: "KAIJU_SESSION_TOKEN_TTL_SECONDS must be a number" })
      .int("KAIJU_SESSION_TOKEN_TTL_SECONDS must be an integer")
      .min(10, "KAIJU_SESSION_TOKEN_TTL_SECONDS must be between 10 and 900")
      .max(900, "KAIJU_SESSION_TOKEN_TTL_SECONDS must be between 10 and 900")
      .default(900),
  })
  .superRefine(distinctInternalKeys);

/** Who limits requests per client at the ingress (KOBE-811). */
export const INGRESS_RATE_LIMIT_SOURCES = ["chart", "external", "none", "unknown"] as const;
export type IngressRateLimitSource = (typeof INGRESS_RATE_LIMIT_SOURCES)[number];

/** Auth settings: required by the API server only (the scheduler never sees these secrets). */
const authSchema = z.object({
  // Public origin of the install: cookie scope and the WebAuthn relying party.
  KAIJU_PUBLIC_URL: z
    .url({ protocol: /^https?$/, error: "KAIJU_PUBLIC_URL must be an http(s) URL" })
    .refine(
      (u) => URL.canParse(u) && new URL(u).pathname === "/",
      "KAIJU_PUBLIC_URL must be an origin without a path",
    )
    .transform((u) => new URL(u).origin),
  KAIJU_AUTH_SECRET: z.string().min(32, "KAIJU_AUTH_SECRET must be at least 32 characters"),
  KAIJU_SETUP_TOKEN: z.string().min(24, "KAIJU_SETUP_TOKEN must be at least 24 characters"),
  // Comma-separated CIDRs of the proxies in front of the server (Traefik / load balancer).
  KAIJU_TRUSTED_PROXIES: z
    .string()
    .default("")
    .transform((v) =>
      v
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0),
    )
    .pipe(z.array(z.cidrv4().or(z.cidrv6()), { error: "KAIJU_TRUSTED_PROXIES must be CIDRs" })),
  // Approval HMAC key (D29, KOBE-37): the server signs approvals and verifies them itself on the
  // MCP proxy's policy re-check; no proxy holds it (KOBE-520). Unset keeps the server up, but every
  // tool call that needs approval is denied (fail closed).
  KAIJU_APPROVAL_KEY: z
    .string()
    .transform((v) => (v === "" ? undefined : v))
    .pipe(z.string().min(32, "KAIJU_APPROVAL_KEY must be at least 32 characters").optional())
    .optional(),
  // HSTS includeSubDomains (KOBE-695, chart `ingress.hsts.includeSubDomains`); HSTS itself is sent
  // whenever KAIJU_PUBLIC_URL is https.
  KAIJU_HSTS_INCLUDE_SUBDOMAINS: z
    .enum(["true", "false"], { error: "KAIJU_HSTS_INCLUDE_SUBDOMAINS must be true or false" })
    .default("false")
    .transform((v) => v === "true"),
  // Who limits requests per client at the ingress (KOBE-811, chart `ingress.rateLimit`): the
  // chart's Traefik middleware, the operator's own edge, nobody, or unknown (no chart-managed
  // Ingress). Only shown in the Site console's health view.
  KAIJU_INGRESS_RATE_LIMIT: z
    .enum(INGRESS_RATE_LIMIT_SOURCES, {
      error: "KAIJU_INGRESS_RATE_LIMIT must be chart, external, none or unknown",
    })
    .default("unknown"),
});

export interface AuthConfig {
  readonly publicUrl: string;
  readonly authSecret: string;
  readonly setupToken: string;
  readonly trustedProxies: readonly string[];
  /** Approval HMAC key; undefined denies every approval request. */
  readonly approvalKey?: string;
  /** Add `includeSubDomains` to the HSTS header (KOBE-695). */
  readonly hstsIncludeSubDomains: boolean;
  /** Who limits requests at the ingress (KOBE-811), for the Site console's health view. */
  readonly ingressRateLimit: IngressRateLimitSource;
}

/** A connection pool size, 1..`max` (KOBE-736). */
/** `<namespace>/<claim>` (validated by the schema) as its parts. */
function pgVolumeOf(raw: string | undefined) {
  if (raw === undefined) return undefined;
  const [namespace = "", claim = ""] = raw.split("/");
  return { namespace, claim };
}

function poolSize(name: string, max: number, fallback: number) {
  return z.coerce
    .number({ error: `${name} must be a number` })
    .int(`${name} must be an integer`)
    .min(1, `${name} must be between 1 and ${max}`)
    .max(max, `${name} must be between 1 and ${max}`)
    .default(fallback);
}

/** Pool sizes of this process (KOBE-736). */
export interface DbPools {
  /** Query pool (`KAIJU_DB_POOL_MAX`). */
  readonly max: number;
  /** Event-stream read pool (`KAIJU_DB_STREAM_POOL_MAX`; the scheduler opens none). */
  readonly streamMax: number;
}

export interface DbTimeouts {
  readonly statementTimeoutMs: number;
  readonly idleInTransactionTimeoutMs: number;
}

export interface Config {
  readonly port: number;
  readonly process: "server" | "scheduler";
  readonly databaseUrl: string;
  /** App-role connection timeouts (KOBE-732). */
  readonly dbTimeouts: DbTimeouts;
  /** Pool sizes (KOBE-736). */
  readonly dbPools: DbPools;
  /** Start-up budget check inputs from the chart (KOBE-736); undefined: no check. */
  readonly dbBudget:
    { readonly serverReplicas: number; readonly peerConnections: number } | undefined;
  /** Sandbox RuntimeClass; undefined means agents stay disabled. */
  readonly runtimeClassName: string | undefined;
  /** Published versions per agent (KOBE-46). */
  readonly agentMaxVersions: number;
  /** Internal listener port (MCP proxy re-check, KOBE-58). */
  readonly internalPort: number;
  /** Keep-alive of the user-facing listener, ms (KOBE-1155). */
  readonly httpKeepAliveMs: number;
  /** Shared with the MCP proxy; without it the internal listener is not started. */
  readonly mcpProxyInternalKey: string | undefined;
  /** The egress proxy's key for git decisions on the internal listener (KOBE-763). */
  readonly egressProxyInternalKey: string | undefined;
  /** The model gateway's key for the tracing configuration (KOBE-643). */
  readonly modelGatewayInternalKey: string | undefined;
  /** The scheduler's key for the tracing configuration (KOBE-932). */
  readonly schedulerInternalKey: string | undefined;
  /** What the server presents to the proxy's internal routes (KOBE-693); falls back to the above. */
  readonly mcpProxyRoutesKey: string | undefined;
  /** The MCP proxy's internal routes base URL, for the pinning probe (KOBE-101). */
  readonly mcpProxyUrl: string | undefined;
  /** The model gateway's origin for the server's own calls (KOBE-219); unset: none. */
  readonly modelGatewayUrl: string | undefined;
  /** KOBE-1119 (CR-6): the hard ceiling on one connector resource read, in MiB (default 16). */
  readonly mcpResourceReadCeilingMib: number;
  /** UTC hour of the nightly retention pass (KOBE-18). */
  readonly retentionHourUtc: number;
  /** The nightly retention pass is paused (KOBE-243). */
  readonly retentionPaused: boolean;
  /** Periods of the retention pass's table sweeps (KOBE-741); null: that sweep is off. */
  readonly retentionSweeps: TableSweepSettings;
  /** Seconds between team-namespace reconciles; 0 = only at start (KOBE-115). */
  readonly teamReconcileSeconds: number;
  /** Seconds between connector drift refreshes; 0 = off (KOBE-102). */
  readonly connectorRefreshSeconds: number;
  /** Hours of unfinished rescans before a skill version is suspended; 0 = never (review g79). */
  readonly skillRescanIncompleteSuspendHours: number;
  /** Sandbox session token lifetime in seconds (900 unless an e2e install shortens it). */
  readonly sessionTokenTtlSeconds: number;
  /** Output limit and context window of models without their own (KOBE-259, chart values). */
  readonly modelTokenDefaults: ModelTokenDefaults;
  /** Scheduler runner settings (KOBE-174); read by the scheduler process only. */
  readonly scheduler: { readonly tickSeconds: number; readonly graceMinutes: number };
  /** SIEM forwarding of audit events (KOBE-19); empty when not configured. */
  readonly auditForwarding: AuditForwardingConfig;
  /** System health (KOBE-928): the thresholds in force and the optional Prometheus URL. */
  readonly systemHealth: {
    readonly thresholds: SystemHealthThresholds;
    readonly prometheusUrl: string | undefined;
    /** Bearer token for that Prometheus (chart Secret); never logged. */
    readonly prometheusToken: string | undefined;
    /** Longhorn's namespace when its check is on (KOBE-929). */
    readonly longhornNamespace: string | undefined;
    /** The test-only threshold override routes (KOBE-931); false on real installs. */
    readonly testOverrides: boolean;
    /** The CNPG cluster's name (KOBE-930); undefined for an external Postgres or reads off. */
    readonly cnpgCluster: string | undefined;
    /** An external Postgres' volume in this cluster (`KAIJU_SYSTEM_HEALTH_PG_VOLUME`, KOBE-966). */
    readonly pgVolume: { readonly namespace: string; readonly claim: string } | undefined;
  };
  /** Present for the API server only. */
  readonly auth?: AuthConfig;
  /** Present for the API server only (invites, password resets, notifications). */
  readonly smtp?: SmtpConfig;
  /** Chart-seeded branding defaults (KOBE-503); API server only, empty when none is set. */
  readonly branding?: BrandingDefaults;
}

function fail(error: z.ZodError): never {
  // Messages only (never input values), so secrets can't leak into logs.
  const issues = error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
  throw new Error(`Invalid configuration: ${issues}`);
}

/** The one startup warning about old KOBE_* names (KOBE-748): names only, never values. */
const warnLegacyEnv: LegacyEnvWarn = (message, fields) => logger.warn(fields, message);

export function loadConfig(
  rawEnv: Readonly<Record<string, string | undefined>>,
  warn: LegacyEnvWarn = warnLegacyEnv,
): Config {
  // KAIJU_* names; the old KOBE_* names stand in for one release (KOBE-748).
  const env = legacyEnv(rawEnv, warn);
  const base = configSchema.safeParse(env);
  if (!base.success) fail(base.error);
  const tokenDefaults = parseModelTokenDefaults(env);
  if (!tokenDefaults.success) fail(tokenDefaults.error);
  let thresholds: SystemHealthThresholds;
  try {
    thresholds = parseThresholds(base.data.KAIJU_SYSTEM_HEALTH_THRESHOLDS);
  } catch (err) {
    throw new Error(`Invalid configuration: ${(err as Error).message}`, { cause: err });
  }
  const config = {
    port: base.data.PORT,
    process: base.data.KAIJU_PROCESS,
    databaseUrl: base.data.KAIJU_DATABASE_URL,
    dbTimeouts: {
      statementTimeoutMs: base.data.KAIJU_DB_STATEMENT_TIMEOUT_MS,
      idleInTransactionTimeoutMs: base.data.KAIJU_DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
    },
    dbPools: { max: base.data.KAIJU_DB_POOL_MAX, streamMax: base.data.KAIJU_DB_STREAM_POOL_MAX },
    dbBudget:
      base.data.KAIJU_DB_BUDGET_SERVER_REPLICAS === undefined
        ? undefined
        : {
            serverReplicas: base.data.KAIJU_DB_BUDGET_SERVER_REPLICAS,
            peerConnections: base.data.KAIJU_DB_BUDGET_PEER_CONNECTIONS ?? 0,
          },
    runtimeClassName: base.data.KAIJU_RUNTIME_CLASS,
    agentMaxVersions: base.data.KAIJU_AGENT_MAX_VERSIONS,
    internalPort: base.data.KAIJU_INTERNAL_PORT,
    httpKeepAliveMs: base.data.KAIJU_HTTP_KEEP_ALIVE_SECONDS * 1000,
    mcpProxyInternalKey: base.data.KAIJU_MCP_PROXY_INTERNAL_KEY,
    egressProxyInternalKey: base.data.KAIJU_EGRESS_PROXY_INTERNAL_KEY,
    modelGatewayInternalKey: base.data.KAIJU_MODEL_GATEWAY_INTERNAL_KEY,
    schedulerInternalKey: base.data.KAIJU_SCHEDULER_INTERNAL_KEY,
    mcpProxyRoutesKey:
      base.data.KAIJU_MCP_PROXY_ROUTES_KEY ?? base.data.KAIJU_MCP_PROXY_INTERNAL_KEY,
    mcpProxyUrl: base.data.KAIJU_MCP_PROXY_URL,
    mcpResourceReadCeilingMib: base.data.KAIJU_MCP_RESOURCE_READ_CEILING_MIB,
    modelGatewayUrl:
      base.data.KAIJU_MODEL_GATEWAY_URL === undefined
        ? undefined
        : new URL(base.data.KAIJU_MODEL_GATEWAY_URL).origin,
    retentionHourUtc: base.data.KAIJU_RETENTION_HOUR_UTC,
    retentionPaused: base.data.KAIJU_RETENTION_PAUSED,
    retentionSweeps: {
      eventsDays: base.data.KAIJU_RETENTION_EVENTS_DAYS,
      readNotificationsDays: base.data.KAIJU_RETENTION_READ_NOTIFICATIONS_DAYS,
      runUsageMonths: base.data.KAIJU_RETENTION_RUN_USAGE_MONTHS,
      evalHistoryMonths: base.data.KAIJU_RETENTION_EVAL_HISTORY_MONTHS,
    },
    teamReconcileSeconds: base.data.KAIJU_TEAM_RECONCILE_SECONDS,
    connectorRefreshSeconds: base.data.KAIJU_CONNECTOR_REFRESH_SECONDS,
    skillRescanIncompleteSuspendHours: base.data.KAIJU_SKILL_RESCAN_INCOMPLETE_SUSPEND_HOURS,
    sessionTokenTtlSeconds: base.data.KAIJU_SESSION_TOKEN_TTL_SECONDS,
    modelTokenDefaults: tokenDefaults.data,
    scheduler: {
      tickSeconds: base.data.KAIJU_SCHEDULER_TICK_SECONDS,
      graceMinutes: base.data.KAIJU_SCHEDULER_GRACE_MINUTES,
    },
    auditForwarding: loadAuditForwardingConfig(env),
    systemHealth: {
      thresholds,
      prometheusUrl: base.data.KAIJU_SYSTEM_HEALTH_PROMETHEUS_URL,
      prometheusToken: base.data.KAIJU_SYSTEM_HEALTH_PROMETHEUS_TOKEN || undefined,
      longhornNamespace: base.data.KAIJU_SYSTEM_HEALTH_LONGHORN_NAMESPACE,
      cnpgCluster: base.data.KAIJU_SYSTEM_HEALTH_CNPG_CLUSTER,
      pgVolume: pgVolumeOf(base.data.KAIJU_SYSTEM_HEALTH_PG_VOLUME),
      testOverrides: base.data.KAIJU_SYSTEM_HEALTH_TEST_OVERRIDES,
    },
  };
  if (config.process !== "server") return config;
  const auth = authSchema.safeParse(env);
  if (!auth.success) fail(auth.error);
  const smtp = smtpSchema.safeParse(env);
  if (!smtp.success) fail(smtp.error);
  const branding = brandingDefaultsSchema.safeParse(env);
  if (!branding.success) fail(branding.error);
  return {
    ...config,
    auth: {
      publicUrl: auth.data.KAIJU_PUBLIC_URL,
      authSecret: auth.data.KAIJU_AUTH_SECRET,
      setupToken: auth.data.KAIJU_SETUP_TOKEN,
      trustedProxies: auth.data.KAIJU_TRUSTED_PROXIES,
      hstsIncludeSubDomains: auth.data.KAIJU_HSTS_INCLUDE_SUBDOMAINS,
      ingressRateLimit: auth.data.KAIJU_INGRESS_RATE_LIMIT,
      ...(auth.data.KAIJU_APPROVAL_KEY ? { approvalKey: auth.data.KAIJU_APPROVAL_KEY } : {}),
    },
    smtp: smtp.data,
    branding: branding.data,
  };
}
