/**
 * Rows the server writes into a fresh site when it starts, before anyone signs up (KOBE-422):
 * the gallery agents (`services/server/src/gallery/seed.ts`, at every start), Kaiju's own catalog
 * skills (`services/server/src/skills/kaiju-seed.ts`, KOBE-317) with their Default tags and sync
 * jobs, the chart's branding defaults (KOBE-503, `services/server/src/branding/defaults.ts`,
 * written only while each key is unset), the built-in Kaiju MCP connector row (KOBE-618), the
 * single sign-on providers the chart declares (`auth.sso.providers`, `managed_by = 'helm'`,
 * KOBE-626), the audit events of that seeding, and the background
 * jobs' own bookkeeping in `site_settings` (retention, PII erasure, SIEM forwarding). The catalog
 * skills' bytes in the bucket (`<prefix>skills/catalog/<sha256>`) need nothing here: the restore
 * leaves objects that are not in the backup untouched, and the backup's rows name the same
 * content-addressed keys.
 * `kaiju restore`
 * accepts a target holding only these and replaces them with the backup's rows, in its one
 * transaction; any other row in these tables (a personal agent, a person's audit event, a setting
 * someone chose) is real data and the target is refused.
 *
 * `rows` is a SQL condition over one row of the table (unqualified column names), true for a
 * startup-seeded row. `services/server/src/startup/startup-seeds.db.test.ts` runs one pass of the
 * server's start-up jobs (`services/server/src/startup/jobs.ts`, the list `index.ts` starts) on
 * a fresh database and fails when one writes a row these conditions don't cover, so a new
 * start-up writer must be added here.
 */
export interface StartupSeed {
  readonly why: string;
  readonly rows: string;
}

/** The gallery's own audit actions, written by the system (no actor, no team). */
const GALLERY_AUDIT_ACTIONS = [
  "agent.created",
  "agent.updated",
  "agent.published",
  "agent.archived",
  "agent.unarchived",
] as const;

/** The Default sync's system events (KOBE-314); only those for Kaiju's own skills are seeds. */
const DEFAULT_SYNC_AUDIT_ACTIONS = [
  "skill.default.synced",
  "skill.default.sync_failed",
  "skill.default.applied",
] as const;

/** What the daily Skills Repo check finds or refuses (KOBE-1188): the next check finds it again. */
const SKILL_REPO_AUDIT_ACTIONS = [
  "skill.repo.checked",
  "skill.repo.check_failed",
  "skill.repo.skill_refused",
] as const;

/**
 * The system's events of the chart's SSO providers upsert (KOBE-626); a site admin's changes to a
 * console provider carry a person as the actor, so they are real data.
 */
const HELM_SSO_AUDIT_ACTIONS = [
  "identity.sso.provider.created",
  "identity.sso.provider.updated",
  "identity.sso.provider.enabled",
  "identity.sso.provider.disabled",
] as const;

/**
 * Kaiju's publisher (KOBE-317) as a condition that holds on the schema of any release: the backup
 * and restore of a database from before the rename (KOBE-831, migration 0262) see the enum value
 * `kobe`, which `= 'kaiju'` would refuse as invalid input, so the value is compared as text and
 * both spellings count (permanent: such backups stay restorable).
 */
const KAIJU_PUBLISHER = "publisher::text IN ('kaiju', 'kobe')";

/** Kaiju's own catalog skills, as a subquery of their ids. */
const KAIJU_SKILL_IDS = `SELECT id FROM public.registry_skills WHERE ${KAIJU_PUBLISHER}`;

/** `site_settings` keys only background jobs write: where a pass or a sweep stands. */
export const JOB_SETTING_KEYS = [
  "retention.pass_started_at",
  "retention.last_pass_at",
  "retention.cursor",
  "audit.pii_sweep_seq",
  "audit.pii_sweep_resume_at",
  // The last team namespace reconcile while some namespace fails (KOBE-850); never written on a
  // healthy install, deleted once none fail.
  "sandbox.team_reconcile.last",
  // The System health runner's daily database size samples for the weekly growth (KOBE-930).
  "system_health.pg_size_samples",
  // Pass leases (KOBE-1086, KOBE-1087): when the last skill eval reaper and connector refresh pass
  // started, so one replica runs each per interval.
  "skill_eval.reaper.last_pass_at",
  "connectors.refresh.last_pass_at",
  // The skill eval and agent scenario timer sweeps' pass leases (KOBE-1089).
  "skill_eval.sweep.last_pass_at",
  "agent_scenario.sweep.last_pass_at",
  // The one-off image input backfill's progress (KOBE-1144). Replaced on restore, it may run
  // again there: models an admin or the backfill already changed are skipped by their audit.
  "models.image_input_backfill",
  // The project files check (KOBE-1208): its pass lease and the member it got to.
  "projects.mounts_check.last_pass_at",
  "projects.mounts_check.cursor",
] as const;

/**
 * Branding keys the chart's defaults seed (KOBE-503) while unset; each is audited as the
 * `site.branding.updated` setting named by the part after `branding.`. An admin's write of the same
 * key is audited with a person as the actor in the same transaction, so a key with such an event
 * is the admin's choice: real data.
 */
export const SEEDED_BRANDING_KEYS = [
  "branding.app_name",
  "branding.show_name",
  "branding.theme",
] as const;

/** Per destination (`audit.forward.syslog`, `audit.forward.otlp`): the forwarder's position. */
export const FORWARD_STATE_PREFIX = "audit.forward.";

const list = (values: readonly string[]): string => values.map((v) => `'${v}'`).join(", ");

/** A branding key no person has written: no admin `site.branding.updated` event for its setting. */
const SEEDED_BRANDING_ROW =
  `(key IN (${list(SEEDED_BRANDING_KEYS)}) AND NOT EXISTS (` +
  `SELECT 1 FROM public.audit_log a WHERE a.action = 'site.branding.updated'` +
  ` AND a.actor_kind <> 'system' AND a.target ->> 'setting' = substr(key, ${"branding.".length + 1})))`;

export const STARTUP_SEEDED_ROWS: Readonly<Record<string, StartupSeed>> = {
  site_agents: {
    why: "gallery agents seeded at every server start (KOBE-87)",
    // Archived only by the seed itself (a person's archive is real data), and not customized by
    // a site admin (KOBE-494: their edits are real data too).
    rows: "gallery_key IS NOT NULL AND (archived_by IS NULL OR archived_by = 'seed') AND customized_at IS NULL",
  },
  site_agent_versions: {
    why: "the versions the gallery seed publishes (no person publishes them)",
    rows: "published_by IS NULL AND agent_id IN (SELECT id FROM public.site_agents WHERE gallery_key IS NOT NULL)",
  },
  registry_skills: {
    why: "Kaiju's own catalog skills, published at every server start (KOBE-317)",
    rows: KAIJU_PUBLISHER,
  },
  registry_versions: {
    why: "the versions of Kaiju's catalog skills the seed publishes (no person submits them)",
    rows: KAIJU_PUBLISHER,
  },
  registry_skill_tags: {
    why: "the Default tags the Kaiju skills seed adds (no person adds them)",
    rows: "by_kobe",
  },
  skill_default_syncs: {
    why: "the Default sync jobs the Kaiju skills seed queues (no person requests them)",
    rows: "by_kobe",
  },
  team_skill_installs: {
    why: "installs Kaiju's own Default sync makes (none on a fresh site: it has no teams)",
    rows: "by_kobe",
  },
  skill_repo_entries: {
    why: "what the Skills Repo check found (KOBE-1188); derived, until a skill is approved from it",
    rows: "skill_id IS NULL",
  },
  skill_rescan_runs: {
    why: "the rescan job's pass per scanner rule set (KOBE-313); one that suspended a version is real data",
    rows: "suspended = 0 AND jsonb_array_length(suspensions) = 0",
  },
  skill_usage_snapshots: {
    why: "catalog usage aggregates the usage job computes per closed window (KOBE-339); derived, recomputed",
    rows: "true",
  },
  system_health_latest: {
    why: "the System health runner's latest result per check (KOBE-928); derived, re-run every minute",
    rows: "true",
  },
  system_health_transitions: {
    why: "the System health checks' status changes (KOBE-928); derived from the checks",
    rows: "true",
  },
  system_job_runs: {
    why: "the background jobs' pass record (KOBE-928), written by every pass",
    rows: "true",
  },
  audit_log: {
    why: "the system's audit events of the gallery, Kaiju skills, branding defaults and Helm SSO provider seeds, of the Default sync of Kaiju's skills and of the Skills Repo check",
    rows:
      `actor_kind = 'system' AND actor_id IS NULL AND (` +
      `(team_id IS NULL AND action IN (${list(GALLERY_AUDIT_ACTIONS)}) AND target ->> 'scope' = 'gallery')` +
      ` OR (team_id IS NULL AND action = 'skill.kobe.published')` +
      ` OR (team_id IS NULL AND action IN (${list(SKILL_REPO_AUDIT_ACTIONS)}))` +
      // Only the branding defaults seed writes this event as the system; an admin's is a person's.
      ` OR (team_id IS NULL AND action = 'site.branding.updated')` +
      // Only the chart's SSO providers upsert writes these as the system (KOBE-626).
      ` OR (team_id IS NULL AND action IN (${list(HELM_SSO_AUDIT_ACTIONS)}))` +
      // A site admin's Default jobs write the same system events for their skills: real data.
      ` OR (action IN (${list(DEFAULT_SYNC_AUDIT_ACTIONS)}) AND target ->> 'skillId' IN (SELECT id::text FROM (${KAIJU_SKILL_IDS}) k))` +
      `)`,
  },
  connectors: {
    why: "the built-in Kaiju MCP connector row seeded at every server start (KOBE-618)",
    rows: "builtin IS NOT NULL",
  },
  sso_providers: {
    why: "the single sign-on providers the chart declares (auth.sso.providers), upserted at every server start (KOBE-626); console providers are real data",
    rows: "managed_by = 'helm'",
  },
  site_settings: {
    why: "where the retention pass, the audit PII sweep and SIEM forwarding stand (KOBE-18, KOBE-17, KOBE-19), a failing team namespace reconcile (KOBE-850), the pass leases of the reaper, connector refresh and the eval and scenario sweeps (KOBE-1086, KOBE-1087, KOBE-1089), the image input backfill's progress (KOBE-1144), and the chart's branding defaults no admin has changed (KOBE-503)",
    rows: `key IN (${list(JOB_SETTING_KEYS)}) OR key LIKE '${FORWARD_STATE_PREFIX}%' OR ${SEEDED_BRANDING_ROW}`,
  },
};

export function startupSeed(table: string): StartupSeed | undefined {
  return Object.hasOwn(STARTUP_SEEDED_ROWS, table) ? STARTUP_SEEDED_ROWS[table] : undefined;
}
