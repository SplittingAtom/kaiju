import type { TeamRole } from "@kaiju/db";
import type { SiteGrant } from "@kaiju/protocol";

/**
 * The fixed role model (spec D8) as one permission matrix. Each permission names the least
 * privileged role that holds it; roles are hierarchical (Owner > Admin > User;
 * team_admin > contributor > member). Site and team permissions are separate maps: a site role
 * never grants a team permission, so site admins reach team content only through break-glass.
 * Custom roles are out of scope for v1.
 */

/** Site role as stored in `site_roles`; null is a plain User. */
export type SiteRole = "owner" | "admin" | null;

const SITE_RANK = { user: 0, admin: 1, owner: 2 } as const;
type SiteLevel = keyof typeof SITE_RANK;

const TEAM_RANK: Readonly<Record<TeamRole, number>> = { member: 0, contributor: 1, team_admin: 2 };

export const SITE_PERMISSIONS = {
  "site.settings.manage": "admin",
  "site.users.manage": "admin",
  "site.teams.manage": "admin",
  "site.models.manage": "admin",
  "site.policy.manage": "admin",
  "site.connectors.manage": "admin",
  "site.gallery.manage": "admin",
  "site.blocklist.manage": "admin",
  /**
   * Publish one agent version below the Site minimum Orbit score (or without a run), with a reason;
   * audited as agent.orbit.overridden (KOBE-1033, Agent builder AB-8).
   */
  "site.agents.orbit_override": "admin",
  /** Approve a team skill version whose scan is Block (KOBE-312), with a reason; audited. */
  "site.skills.override_scan": "admin",
  /** Catalog tags: the topic vocabulary, the Default system tag and Default moves (KOBE-314). */
  "site.skills.catalog.manage": "admin",
  /** The Skill Registry queue and every review action (KOBE-331, SK22); see skillReviewAllows. */
  "site.skills.review": "admin",
  /** Give and take site grants such as Skill reviewer (KOBE-331, SK22). */
  "site.grants.manage": "admin",
  /**
   * Semantic memory (KOBE-380, SM19): curate Site items and accept or dismiss the Site proposals
   * Team admins confirmed (Site admins; also the Site memory steward grant, see
   * siteMemoryAllows), and make an item Policy or not (Site admins only).
   */
  "site.memory.curate": "admin",
  "site.memory.policy": "admin",
  "site.memory.site_proposals.decide": "admin",
  "site.egress.manage": "admin",
  "site.retention.manage": "admin",
  "site.legal_hold.manage": "admin",
  "site.audit.read": "admin",
  // Usage and spend across every team (KOBE-43, D30): counts and costs, never team content.
  "site.usage.read": "admin",
  /** The System health page, its API and the home tile (KOBE-928, system-health spec §8). */
  "site.health.view": "admin",
  // The site budget and default per-user request rate (KOBE-42, D30).
  "site.budgets.manage": "admin",
  "site.break_glass.request": "admin",
  // D10: a second Admin or the Owner approves (enforced again by the database trigger).
  "site.break_glass.approve": "admin",
  /**
   * Request, approve, deny, withdraw and confirm a Workspace deletion (KOBE-790, delete-workspace
   * §5.15): Site admins and the owner, narrowed by the approval rule, which the `teams` guard
   * trigger enforces (under `owner_only` it refuses everyone but the owner).
   */
  "site.teams.delete": "admin",
  /** Cancel a Workspace deletion during the grace period: any Site admin, alone (§5.2). */
  "site.teams.delete_cancel": "admin",
  /** Who may delete a Workspace (KOBE-788, delete-workspace §5.2): the Site owner alone. */
  "site.settings.workspace_deletion": "owner",
  "site.roles.manage": "owner",
  "site.ownership.transfer": "owner",
} as const satisfies Record<`site.${string}`, SiteLevel>;

export const TEAM_PERMISSIONS = {
  // Member: chat and use what the team offers; personal items and schedules.
  "team.read": "member",
  "team.members.read": "member",
  "team.chat": "member",
  "team.agents.use": "member",
  "team.personal.create": "member",
  "team.grants.connect": "member",
  "team.schedules.personal": "member",
  // Contributor (was builder, Workspaces MG1): create and publish to the team.
  "team.agents.build": "contributor",
  "team.agents.publish": "contributor",
  "team.skills.publish": "contributor",
  "team.projects.create": "contributor",
  // Team admin: run the team.
  "team.members.manage": "team_admin",
  "team.models.manage": "team_admin",
  "team.budgets.manage": "team_admin",
  "team.connectors.manage": "team_admin",
  "team.policy.manage": "team_admin",
  "team.egress.manage": "team_admin",
  // Workspace git (KOBE-757, spec §7): connect, test, limit and disconnect git organizations.
  "team.git.manage": "team_admin",
  "team.skills.review": "team_admin",
  /** Uninstall catalog skills (a Default one records an opt-out) and reinstall defaults (SK7). */
  "team.skills.installs.manage": "team_admin",
  "team.retention.manage": "team_admin",
  // The pre-publish Orbit eval gate: switch and threshold (KOBE-93).
  "team.eval.manage": "team_admin",
  // The team's memory switches (KOBE-155, D24).
  "team.memory.manage": "team_admin",
  /**
   * Semantic memory (KOBE-380, SM19): curate Workspace items (Team admins; also Workspace memory
   * stewards of any role, see teamMemoryAllows) and confirm a Workspace item as a Site proposal
   * (Team admins only). Contributors and Members get no memory rights from the role.
   */
  "team.memory.curate": "team_admin",
  "team.memory.site_proposals.confirm": "team_admin",
  // The team's audit view (D6): events recorded for this team only (KOBE-15).
  "team.audit.read": "team_admin",
  "team.schedules.pause": "team_admin",
  "team.agents.suspend": "team_admin",
  // Edit or delete any team agent, not only your own (KOBE-45; like projects, D23).
  "team.agents.manage": "team_admin",
  "team.projects.manage": "team_admin",
} as const satisfies Record<`team.${string}`, TeamRole>;

export type SitePermission = keyof typeof SITE_PERMISSIONS;
export type TeamPermission = keyof typeof TEAM_PERMISSIONS;

export function siteRoleAllows(role: SiteRole, permission: SitePermission): boolean {
  return SITE_RANK[role ?? "user"] >= SITE_RANK[SITE_PERMISSIONS[permission]];
}

export function teamRoleAllows(role: TeamRole | null, permission: TeamPermission): boolean {
  return role !== null && TEAM_RANK[role] >= TEAM_RANK[TEAM_PERMISSIONS[permission]];
}

/** Sorted site permissions of a role (for clients deciding what to show). */
export function sitePermissionsFor(role: SiteRole): SitePermission[] {
  return (Object.keys(SITE_PERMISSIONS) as SitePermission[])
    .filter((p) => siteRoleAllows(role, p))
    .sort();
}

/**
 * Sorted team permissions of a role; none for a non-member. `memorySteward`: the caller is a
 * Workspace memory steward (KOBE-380), which adds {@link MEMORY_STEWARD_TEAM_PERMISSIONS}.
 */
export function teamPermissionsFor(
  role: TeamRole | null,
  grants: { readonly memorySteward?: boolean } = {},
): TeamPermission[] {
  const who = { role, memorySteward: grants.memorySteward === true };
  return (Object.keys(TEAM_PERMISSIONS) as TeamPermission[])
    .filter((p) => teamMemoryAllows(who, p))
    .sort();
}

/**
 * Actions on the Skill Registry (KOBE-331, SK22). Site admins and the Owner (`site.skills.review`)
 * may do all of them; the **Skill reviewer** grant, checked beside the role ladder, allows only
 * {@link SKILL_REVIEWER_ACTIONS}: never block, withdraw, revoke, tag Default or change settings.
 */
export const SKILL_REVIEW_ACTIONS = [
  "queue.read",
  "claim",
  "comment",
  "rerun",
  "approve",
  "request_changes",
  "reject",
  "reject_and_block",
  "withdraw",
  "revoke",
  "tag_default",
  "settings",
] as const;
export type SkillReviewAction = (typeof SKILL_REVIEW_ACTIONS)[number];

const SKILL_REVIEWER_ACTIONS: ReadonlySet<SkillReviewAction> = new Set([
  "queue.read",
  "claim",
  "comment",
  "rerun",
  "approve",
  "request_changes",
  "reject",
]);

export interface SkillReviewWho {
  readonly siteRole: SiteRole;
  readonly grants: readonly SiteGrant[];
}

export function skillReviewAllows(who: SkillReviewWho, action: SkillReviewAction): boolean {
  if (siteRoleAllows(who.siteRole, "site.skills.review")) return true;
  return who.grants.includes("skill_reviewer") && SKILL_REVIEWER_ACTIONS.has(action);
}

/**
 * Memory stewards (KOBE-380, spec SM19): a grant on top of any role, never a role. A Workspace
 * steward (a `memory_stewards` row, given by a Team admin) curates Workspace memory; a Site
 * steward (the `memory_steward` site grant, given by a Site admin) curates Site memory and accepts
 * or dismisses Site proposals (spec: Team admin confirms, Site admin or Site steward accepts).
 * Neither sets Policy; a Workspace steward never confirms a Site proposal; neither changes memory
 * switches or gains any non-memory right: the grants add exactly these permissions.
 */
export const MEMORY_STEWARD_TEAM_PERMISSIONS = [
  "team.memory.curate",
] as const satisfies readonly TeamPermission[];
export const MEMORY_STEWARD_SITE_PERMISSIONS = [
  "site.memory.curate",
  "site.memory.site_proposals.decide",
] as const satisfies readonly SitePermission[];

const TEAM_STEWARD: ReadonlySet<TeamPermission> = new Set(MEMORY_STEWARD_TEAM_PERMISSIONS);
const SITE_STEWARD: ReadonlySet<SitePermission> = new Set(MEMORY_STEWARD_SITE_PERMISSIONS);

export interface TeamMemoryWho {
  readonly role: TeamRole | null;
  /** Holds a `memory_stewards` row in this Workspace (only a member can). */
  readonly memorySteward: boolean;
}

/** {@link teamRoleAllows} plus the Workspace memory steward grant; never for a non-member. */
export function teamMemoryAllows(who: TeamMemoryWho, permission: TeamPermission): boolean {
  if (teamRoleAllows(who.role, permission)) return true;
  return who.role !== null && who.memorySteward && TEAM_STEWARD.has(permission);
}

export interface SiteMemoryWho {
  readonly siteRole: SiteRole;
  readonly grants: readonly SiteGrant[];
}

/** {@link siteRoleAllows} plus the `memory_steward` site grant. */
export function siteMemoryAllows(who: SiteMemoryWho, permission: SitePermission): boolean {
  if (siteRoleAllows(who.siteRole, permission)) return true;
  return who.grants.includes("memory_steward") && SITE_STEWARD.has(permission);
}

/**
 * A write to Site memory (KOBE-380 review M-1, SM23): an item create/patch/archive/restore/pin/
 * revert (`item`), or accepting a Site proposal (`proposal`). The item store (KOBE-378) and the
 * Site proposal accept route (KOBE-402/403) must call {@link siteMemoryWriteAllows}.
 */
export interface SiteMemoryWrite {
  readonly via: "item" | "proposal";
  /** The body names `policy`, true or false (accepting a proposal "as Policy" included). */
  readonly policyField: boolean;
  /** The target item is Policy now: editing, archiving, pinning or reverting it changes Policy. */
  readonly targetIsPolicy: boolean;
}

/**
 * Curate (`item`) or decide (`proposal`) as for {@link siteMemoryAllows}; any Policy change also
 * needs `site.memory.policy` (Site admins and the Owner only), so a Site steward never sets,
 * clears or edits Policy.
 */
export function siteMemoryWriteAllows(who: SiteMemoryWho, write: SiteMemoryWrite): boolean {
  const base = write.via === "item" ? "site.memory.curate" : "site.memory.site_proposals.decide";
  if (!siteMemoryAllows(who, base)) return false;
  if (write.policyField || write.targetIsPolicy) return siteMemoryAllows(who, "site.memory.policy");
  return true;
}
