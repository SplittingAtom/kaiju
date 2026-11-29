/**
 * Web pages that emails link to (KOBE-257): one place for the console URLs, so a route move in
 * apps/web is one edit here. The site console is `/admin/site` (it was `/admin/site`, which
 * still redirects); the team console is `/admin/team`.
 */
const SITE_CONSOLE = "/admin/site";
const TEAM_CONSOLE = "/admin/team";

export const CONSOLE_PATHS = {
  siteBreakGlass: `${SITE_CONSOLE}/break-glass`,
  siteConnectors: `${SITE_CONSOLE}/connectors`,
  siteEgress: `${SITE_CONSOLE}/egress`,
  siteSso: `${SITE_CONSOLE}/sso`,
  /** Teams: a Workspace's deletion is requested, approved and cancelled there (KOBE-790). */
  siteTeams: `${SITE_CONSOLE}/teams`,
  sitePortableBreakGlass: `${SITE_CONSOLE}/portable-break-glass`,
  siteUsage: `${SITE_CONSOLE}/usage`,
  teamAudit: `${TEAM_CONSOLE}/audit`,
  teamBreakGlass: `${TEAM_CONSOLE}/break-glass`,
  teamBudgets: `${TEAM_CONSOLE}/budgets`,
  teamEgress: `${TEAM_CONSOLE}/egress`,
  /** The Git section (KOBE-761 builds the page; KOBE-760 links to it from expiry emails). */
  teamGit: `${TEAM_CONSOLE}/git`,
  teamSkillReview: `${TEAM_CONSOLE}/skill-review`,
  teamSkills: `${TEAM_CONSOLE}/skills`,
  mySkills: "/me/skills",
  /** The chat: members see their own budget there (the budget banner); no admin console needed. */
  chat: "/",
} as const;
