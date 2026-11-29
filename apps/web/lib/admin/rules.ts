/**
 * Which actions a console offers, mirroring the server's rules so people aren't shown buttons
 * that can only fail. The server decides; these never grant anything.
 */
import type { SiteUser } from "./api/site/users";
import type { SiteRole } from "./nav/types";

/** Deactivation (KOBE-13): Admins act on Users, only the Owner on Admins; nobody on the Owner or themselves. */
export function canChangeActivation(
  me: { readonly userId: string; readonly role: SiteRole },
  target: Pick<SiteUser, "id" | "siteRole">,
): boolean {
  if (target.id === me.userId || target.siteRole === "owner") return false;
  if (target.siteRole === "admin") return me.role === "owner";
  return me.role === "owner" || me.role === "admin";
}

/** Granting/revoking Admin and transferring ownership are the Owner's (KOBE-14). */
export function canManageSiteRoles(role: SiteRole): boolean {
  return role === "owner";
}

/** Turning required 2FA off weakens every account: Owner only (site-settings route). */
export function canTurnOffRequiredTwoFactor(role: SiteRole): boolean {
  return role === "owner";
}

/** Stopping to require single sign-on weakens every account too: Owner only (KOBE-774). */
export function canTurnOffRequiredSso(role: SiteRole): boolean {
  return role === "owner";
}

/**
 * Delete workspace… (KOBE-791, spec delete-workspace §5.2): under `two_admins` any Site admin (or
 * the owner) may ask, under `owner_only` the Site owner only. An unknown rule shows the button to
 * both: the server's guard decides either way.
 */
export function canAskToDeleteWorkspace(
  role: SiteRole,
  rule: "two_admins" | "owner_only" | null,
): boolean {
  if (role === "user") return false;
  return rule === "owner_only" ? role === "owner" : true;
}

/** Only the Site owner changes who may delete a Workspace (site.settings.workspace_deletion). */
export function canChangeWorkspaceDeletionRule(role: SiteRole): boolean {
  return role === "owner";
}

/** Suggests a team slug from its name, in the server's format (≤ 32, [a-z0-9-], no edge hyphens). */
export function slugFromTeamName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 32)
    .replace(/^-+|-+$/g, "");
}

export const TEAM_SLUG_RE = /^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/;
