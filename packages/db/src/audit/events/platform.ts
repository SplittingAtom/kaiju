import { z } from "zod";
import { GIT_ALLOWED_HOSTS_MAX } from "../../git/types.js";
import {
  egressDomain,
  event,
  id,
  isolationState,
  label,
  rememberLimits,
  toolCallId,
  toolName,
  toolRule,
  version,
  type AuditEventDef,
} from "./fragments.js";

export const PLATFORM_EVENTS = {
  // ── site: site-wide settings ──
  "site.settings.updated": event("site", {
    /** `kaiju_mcp_mode` (KOBE-623): the Kaiju MCP site switch, value `off`, `docs` or `admin`.
     * `kaiju_reads_per_minute` / `kaiju_writes_per_hour` (KOBE-814): the per-person Kaiju admin limits, value 1-10000.
     * `git_connections` (KOBE-757, Workspace git G3): the Site switch, value true or false.
     * `git_allowed_hosts` (KOBE-757): the host limit, value the number of patterns (0 = any host),
     * `hosts` the patterns themselves; `previous` / `previousHosts` the values before.
     * `file_version_keep_versions` / `file_version_keep_days` (KOBE-877): file version retention. */
    setting: z.enum([
      "require_two_factor",
      "audit_pii_retention_hours",
      "kaiju_mcp_mode",
      "kaiju_reads_per_minute",
      "kaiju_writes_per_hour",
      "git_connections",
      "git_allowed_hosts",
      // KOBE-877 (html-iteration HI5): workspace file version retention, value 1-1000 / 1-3650.
      "file_version_keep_versions",
      "file_version_keep_days",
      // KOBE-893 (Smart Starters SS2): whether Workspaces may turn Smart Starters on, value bool.
      "smart_starters_allowed",
      // KOBE-1001 (context-aware starters CS-4): whether Workspaces may use them, value bool.
      "context_starters_allowed",
      // KOBE-986 (EL-4): minutes a connector's input request waits for the member, value 1-30.
      "mcp_elicitation_timeout_minutes",
      "agent_question_wait_minutes", // KOBE-1169
      // KOBE-1033 (Agent builder AB-8): the minimum Orbit score to publish a widened agent, 0-100.
      "agents_publish_min_orbit_score",
      // KOBE-1070: composer dictation, value `browser` or `site_model`, and its transcription
      // model's catalog alias (`none` when cleared).
      "dictation_provider",
      "dictation_model_alias",
      // KOBE-1119 (CR-6): the most one connector resource read passes on, MiB 1-ceiling.
      "mcp_resource_read_max_mib",
      // The three Kaiju settings as rows recorded before the rename name them (KOBE-826): kept in
      // the append-only log, read as they are and explained by the audit view; never written.
      "kobe_mcp_mode",
      "kobe_reads_per_minute",
      "kobe_writes_per_hour",
    ]),
    value: z.union([z.boolean(), z.number().int().nonnegative(), label]),
    hosts: z.array(egressDomain).max(GIT_ALLOWED_HOSTS_MAX).optional(),
    /** The value before the change (KOBE-757: git settings), and for the host list its patterns. */
    previous: z.union([z.boolean(), z.number().int().nonnegative(), label]).optional(),
    previousHosts: z.array(egressDomain).max(GIT_ALLOWED_HOSTS_MAX).optional(),
  }),
  /**
   * The tracing setting changed in the Site console (KOBE-643): what is in force after the
   * change; `capture` is the Capture content switch. `endpointHost` is the collector's host and port only (never its path or query);
   * `headers` says whether the auth headers were set, cleared or kept, `headerNames` their names.
   * Header values are never recorded.
   */
  "site.tracing.updated": event("site", {
    enabled: z.boolean(),
    capture: z.boolean(),
    endpointHost: z
      .string()
      .max(300)
      .regex(/^[A-Za-z0-9.:[\]-]+$/)
      .nullable(),
    headers: z.enum(["set", "cleared", "kept"]),
    headerNames: z
      .array(
        z
          .string()
          .max(256)
          .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/),
      )
      .max(32),
  }),
  /**
   * Site branding changed (KOBE-497, theming TH12): one event per setting. `value` is the new name,
   * the theme's label (a preset id, or `custom` with its accent, corners and font), the new
   * asset's hex sha256, or `default` when the setting was cleared or reset; never the bytes.
   */
  "site.branding.updated": event("site", {
    setting: z.enum([
      "app_name",
      "show_name",
      "theme",
      "logo",
      "logo_dark",
      "favicon",
      "logo_theme_color",
      "logo_color_light",
      "logo_color_dark",
    ]),
    value: z.union([z.string().regex(/^[0-9a-f]{64}$/), label]),
  }),
  /**
   * The test-only System health threshold override was set or cleared (KOBE-931; only on a test
   * install with `systemHealth.testOverrides.enabled`): the checks it names and how many minutes
   * it lasts (0: cleared). Never the threshold values. `expired`: it ran out and the runner
   * removed it and re-ran those checks (KOBE-951; system actor).
   */
  "site.system_health.test_override": event("site", {
    checks: z
      .array(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/))
      .min(1)
      .max(64),
    minutes: z.number().int().min(0).max(15),
    expired: z.literal(true).optional(),
  }),

  // ── platform: isolation runtime, restore (actor: system) ──
  /** A server replica's isolation state changed (spec D4); boot-time "verified" is not recorded. */
  "platform.isolation.changed": event("site", {
    from: isolationState,
    to: isolationState,
    runtimeClass: z.string().max(253).optional(),
    handler: z.string().max(63).optional(),
    replica: z.string().max(253),
  }),
  /** `kaiju restore` loaded a backup into this database (written by the restore transaction). */
  "platform.restore.completed": event("site", {
    backupCreatedAt: z.iso.datetime(),
    tables: z.number().int().nonnegative(),
    rows: z.number().int().nonnegative(),
    /** Who ran the restore (OS user or `--operator`). */
    operator: z.string().regex(/^[A-Za-z0-9._@-]{1,64}$/),
    /** Head of the restored chain, verified inside the restore transaction (absent if empty). */
    auditHeadSeq: z.number().int().positive().optional(),
    auditHeadHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    /**
     * The started target's own chain, replaced by the backup's (KOBE-422: only its start-up
     * events): its head before the restore and its row count. Explains anchors the fresh site
     * logged before the restore. Absent when the target's log was empty.
     */
    replacedAuditHeadSeq: z.number().int().positive().optional(),
    replacedAuditHeadHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    replacedAuditRows: z.number().int().positive().optional(),
  }),

  // ── policy: tool rules and switches (D29, KOBE-35); site rules site-only, others team ──
  "policy.rule.created": event("any", toolRule),
  "policy.rule.updated": event("any", toolRule),
  /** Includes a member revoking their own remember-rule (scope `user`). */
  "policy.rule.deleted": event("any", toolRule),
  /**
   * A member's remembered approval let a call run without asking (KOBE-289), at the sandbox's
   * policy check or the MCP proxy's: one row per call, naming the rule. Never the input.
   */
  "policy.rule.applied": event("team", {
    ruleId: id,
    runId: id,
    toolCallId,
    tool: toolName,
    rememberScope: z.enum(["thread", "today", "run", "day", "month", "forever"]),
    enforcementPoint: z.enum(["sandbox", "mcp_proxy"]),
  }),
  /**
   * An admin's Dangerous agent (AC1, KOBE-476) let a call run without asking, at the sandbox's
   * policy check or the MCP proxy's: one row per call and enforcement point. Never the input.
   */
  "policy.dangerous_mode.applied": event("team", {
    runId: id,
    toolCallId,
    tool: toolName,
    agentId: id.optional(),
    agentVersion: version.optional(),
    enforcementPoint: z.enum(["sandbox", "mcp_proxy"]),
  }),
  /** The site floor's or a team's limits on remembered approvals were saved (KOBE-289). */
  "policy.remember_limits.updated": event("any", rememberLimits),
  /**
   * The Site default or a team's choice of whether `editor_read` shows the agent the values of
   * strings, bytes and containers (KOBE-848); `enabled: null` = the team follows the Site.
   */
  "policy.agent_variable_values.updated": event("any", {
    scope: z.enum(["site", "team"]),
    enabled: z.boolean().nullable(),
  }),
  "policy.settings.updated": event("site", {
    setting: z.enum(["prompt_sandbox_writes"]),
    value: z.boolean(),
  }),

  // ── sandbox: lifecycle metadata only, never pod logs (KOBE-22, D11) ──
  /** A user's sandbox in a team was claimed (system actor, or the user whose request did it). */
  "sandbox.created": event("team", { sandboxId: id, userId: id }),
  /**
   * The server deleted a sandbox (its claim) or a pod because it was not running under the
   * verified isolation runtime, or because isolation was lost (pods only; claims and volumes kept).
   */
  "sandbox.destroyed": event("team", {
    sandboxId: id.optional(),
    userId: id.optional(),
    pod: z
      .string()
      .max(253)
      .regex(/^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/)
      .optional(),
    reason: z.enum(["isolation_mismatch", "isolation_lost"]),
  }),
  /**
   * The server hibernated an idle sandbox (D14: agent-sandbox `Suspended`, volume kept, /tmp
   * wiped) after `idleMinutes` without activity (system actor).
   */
  "sandbox.hibernated": event("team", {
    sandboxId: id,
    userId: id,
    idleMinutes: z.number().int().min(0).max(1440),
    /** idle: the D14 policy; operator: forced by an operator tool (idle time skipped). */
    trigger: z.enum(["idle", "operator"]),
  }),
  /**
   * The server resumed a hibernated sandbox (D14: a command needed it) through the isolation gate,
   * with the current pod template (system actor, or the user whose request woke it).
   */
  "sandbox.woken": event("team", { sandboxId: id, userId: id }),
  /**
   * A hibernated sandbox's agent sent its shutdown proof that the workspace copy is complete
   * (KOBE-733; system actor): `accepted`, or refused with `reason` (`not_hibernated`: before the
   * hibernation was committed; `refused`: another sandbox or connection, an upload in flight).
   */
  "sandbox.volume_proof": event("team", {
    sandboxId: id,
    userId: id,
    accepted: z.boolean(),
    reason: z.enum(["not_hibernated", "refused"]).optional(),
  }),
  /**
   * The dormant-volume reaper deleted a sandbox hibernated for `dormantDays` or more, with its
   * workspace volume, after proving the object-store copy covered the volume (KOBE-733; system
   * actor). The next wake starts a new sandbox and restores the workspace from that copy.
   */
  "sandbox.volume_reclaimed": event("team", {
    sandboxId: id,
    userId: id,
    dormantDays: z.number().int().min(1).max(3650),
  }),
  /**
   * A member's workspace volume was lost with its node (or reported gone or failed by Kubernetes)
   * and the member, or a team admin for them (`byAdmin`), confirmed rebuilding it from the last
   * sync (KOBE-739; actor: who confirmed). Recorded when confirmed, before the old claim and volume
   * are deleted (the cleanup is retried until done); the next wake starts a new sandbox that
   * restores from object storage, where nothing was deleted. Evidence: `reason`, `node` (the node
   * that held it), `firstSeenAt` (when this server first saw that node down; null for a claim Lost
   * or a PV missing/Failed). `lastSyncedAt`: the last push the member was shown (later changes are
   * lost, even if the node returns). `legalHold`: a hold covered the member; the lost volume could
   * not be preserved as evidence.
   */
  "sandbox.volume_rebuilt": event("team", {
    sandboxId: id.optional(),
    userId: id,
    reason: z.enum([
      "claim_lost",
      "volume_missing",
      "volume_failed",
      "node_gone",
      "node_not_ready",
    ]),
    node: z.string().min(1).max(253).optional(),
    firstSeenAt: z.iso.datetime({ offset: true }).nullable(),
    lastSyncedAt: z.iso.datetime({ offset: true }).nullable(),
    legalHold: z.boolean(),
    byAdmin: z.boolean(),
  }),
  /**
   * A confirmed rebuild found, at cleanup, a claim or volume that is not the one it was confirmed
   * for (created after the confirm, or replaced under the same name while it deleted: `replaced`),
   * so it deleted nothing more and ended (KOBE-739, review g72-3; system actor).
   */
  "sandbox.volume_rebuild_refused": event("team", {
    userId: id,
    reason: z.enum(["newer_claim", "newer_volume", "replaced"]),
  }),
  /**
   * A wake found the sandbox's pod ended (evicted, killed) and deleted it so agent-sandbox starts a
   * new one; claim, Sandbox and workspace volume are kept (KOBE-636; system actor, or the user
   * whose request woke it). `cause` in plain terms, `podReason` the pod's own (`Evicted`); the
   * kubelet's message names volumes and limits and stays in the server log.
   */
  "sandbox.restarted": event("team", {
    sandboxId: id,
    userId: id,
    cause: z.enum(["out_of_space", "out_of_memory", "stopped"]),
    podReason: z
      .string()
      .max(64)
      // eslint-disable-next-line no-control-regex
      .regex(/^[^\u0000-\u001f\u007f]*$/),
  }),
  /**
   * A woken sandbox was not Ready within the wake timeout and its run failed
   * `workspace_unavailable` (KOBE-192; system actor). Site scope: `detail` is the cluster's own
   * reason (events, volume phase) and may name nodes and volumes, so team members never see it.
   */
  "sandbox.wake_stalled": event("site", {
    teamId: id,
    sandboxId: id,
    userId: id,
    cause: z.enum([
      "volume_unschedulable",
      "volume_attach",
      "scheduling",
      "image_pull",
      "pod_failed",
      "volume_quota",
      "volume_lost",
      "volume_node_down",
      "sandbox_start_failed",
      "unknown",
    ]),
    detail: z
      .string()
      .max(600)
      // eslint-disable-next-line no-control-regex
      .regex(/^[^\u0000-\u001f\u007f]*$/),
  }),
} as const satisfies Record<string, AuditEventDef>;
