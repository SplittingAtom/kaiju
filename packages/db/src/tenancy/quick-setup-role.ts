import type { SiteWideTable, TeamTable } from "../tenancy.js";
import { TEAM_TABLE_PRIVILEGES, type Privilege } from "./types.js";

/**
 * The Skills QuickSetup role (KOBE-1092, review CR-2; Chris 2026-12-24): `withQuickSetupTeam()`
 * runs each Workspace visit under `SET LOCAL ROLE` to this NOLOGIN role (named after the app role,
 * `quickSetupRoleFor()` in `roles.ts`), so Postgres itself refuses any table the KOBE-993
 * exception does not allow. The migration runner resets the role to exactly these grants on every
 * run. RLS still applies (FORCE ROW LEVEL SECURITY): the team is set transaction-locally as before.
 */

/**
 * Workspace tables QuickSetup may read and change (CLAUDE.md, KOBE-993 and Chris's 2026-12-12
 * extension): skill metadata and installs, their versions and approvals (reviews), and skill
 * install state. Full DML, confined to the visited Workspace by RLS.
 */
export const QUICK_SETUP_TEAM_TABLES = [
  "team_skills",
  "team_skill_versions",
  "team_skill_reviews",
  "team_skill_installs",
  "member_skill_enablements",
  "team_skill_requests",
  "team_skill_optouts",
  "team_skill_blocks",
] as const satisfies readonly TeamTable[];

/**
 * Column grants: `team_members` read-only, user ids and roles only (to apply install answers);
 * `audit_log` only the columns an audit insert returns (`recordAudit`'s RETURNING), none of an
 * event's content (no team, action, actor or target).
 */
export const QUICK_SETUP_COLUMN_GRANTS = {
  team_members: { SELECT: ["team_id", "user_id", "role"] },
  audit_log: { SELECT: ["id", "seq", "at", "hash"] },
} as const satisfies Partial<
  Record<TeamTable | SiteWideTable, Readonly<Partial<Record<Privilege, readonly string[]>>>>
>;

/**
 * Site-wide tables (no team data, no RLS) the visit itself uses, at most what the app role has:
 * `teams` for the Workspace lookup; the Catalog (`registry_*`: a Workspace skill published to the
 * Catalog, a Catalog skill installed); the acting Site admin's own personal skills (a Workspace
 * skill copied to Mine); the skill blocklist and hash checks the scan reads and records; and the
 * `quick_setup.*` audit rows, INSERT only (written in the same transaction as the change they
 * record, so a change is never left unaudited; the role cannot read events back).
 */
export const QUICK_SETUP_SITE_WIDE_GRANTS = {
  teams: ["SELECT"],
  // UPDATE: the publisher guard trigger locks the skill row (FOR KEY SHARE) on a version insert.
  registry_skills: ["SELECT", "INSERT", "UPDATE"],
  registry_versions: ["SELECT", "INSERT"],
  registry_tags: ["SELECT"],
  registry_skill_tags: ["SELECT"],
  personal_skills: ["SELECT", "INSERT", "UPDATE"],
  personal_skill_versions: ["SELECT", "INSERT"],
  personal_skill_scans: ["SELECT", "INSERT"],
  skill_blocklist: ["SELECT"],
  skill_hash_checks: ["SELECT", "INSERT"],
  audit_log: ["INSERT"],
} as const satisfies Partial<Record<SiteWideTable, readonly Privilege[]>>;

const TEAM_SET: ReadonlySet<string> = new Set(QUICK_SETUP_TEAM_TABLES);

/** Table privileges the migration runner grants the QuickSetup role on `table` (undefined: none). */
export function quickSetupPrivilegesFor(table: string): readonly Privilege[] | undefined {
  if (TEAM_SET.has(table)) return TEAM_TABLE_PRIVILEGES;
  return (QUICK_SETUP_SITE_WIDE_GRANTS as Partial<Record<string, readonly Privilege[]>>)[table];
}

/** Column privileges the migration runner grants the QuickSetup role on `table`. */
export function quickSetupColumnPrivilegesFor(
  table: string,
): Readonly<Partial<Record<Privilege, readonly string[]>>> | undefined {
  return (
    QUICK_SETUP_COLUMN_GRANTS as Partial<
      Record<string, Readonly<Partial<Record<Privilege, readonly string[]>>>>
    >
  )[table];
}
