import { createMiddleware } from "hono/factory";
import { delegationOf } from "../kaiju-mcp/delegation.js";

/**
 * What an agent may change with its member's rights (KOBE-1214, Shared Folders SE4): nothing under
 * `/v1`, but for the routes below, which the Kaiju connector's own tools call. Their executor
 * (`kaiju-mcp/execute.ts`) is the only maker of a delegated session. Everything else is the member's
 * own work, answer or decision in a browser: approvals, the agent's questions, runs, conversations,
 * files, credentials and so on. An agent's other tools (`save_shared_files`, `ask_user`, ...) reach the
 * server over the sandbox's connection, where the policy decides each call; none is a route here.
 *
 * `kaiju-mcp/delegated-writes.test.ts` holds the list to the tools, both ways. A new entry needs a
 * security review.
 */
export interface AllowedDelegatedWrite {
  readonly method: "POST" | "PUT" | "PATCH" | "DELETE";
  /** As the route is declared, without `/v1`. `:id` and `:...Id` match a UUID only. */
  readonly path: string;
  /** The Kaiju tools that call it. */
  readonly tools: readonly string[];
  /** What they need it for. */
  readonly why: string;
}

const allowed = (
  method: AllowedDelegatedWrite["method"],
  path: string,
  tools: string,
  why: string,
): AllowedDelegatedWrite => ({ method, path, tools: tools.split(" "), why });

/** Posts a question and changes nothing. */
export const PREVIEWS: readonly AllowedDelegatedWrite[] = [
  allowed(
    "POST",
    "/team/memory/workbench/preview",
    "team_memory_preview",
    "shows what a prompt would recall from the Workspace's shared memory",
  ),
  allowed(
    "POST",
    "/site/memory/workbench/preview",
    "site_memory_preview",
    "shows what a prompt would recall from Site memory",
  ),
];

/** An admin's change in a console, made by an admin's agent; each one asks. */
export const ADMIN_CHANGES: readonly AllowedDelegatedWrite[] = [
  allowed("PUT", "/memory/settings", "team_memory_set", "turns Workspace memory on or off"),
  allowed("POST", "/schedules/:id/pause", "team_schedules_pause", "pauses a schedule"),
  allowed("POST", "/schedules/:id/resume", "team_schedules_resume", "resumes one"),
  allowed(
    "PUT",
    "/team/agent-roster/:agentId",
    "team_agents_suspend team_agents_resume",
    "suspends or resumes an agent in the Workspace",
  ),
  allowed("PUT", "/team/budgets/team", "team_budgets_set_team", "sets the Workspace's budget"),
  allowed("PUT", "/team/budgets/members/:userId", "team_budgets_set_member", "sets a member's"),
  allowed("DELETE", "/team/budgets/members/:userId", "team_budgets_set_member", "removes it"),
  allowed("PUT", "/team/connectors/:id", "team_connectors_set_exposure", "offers a connector"),
  allowed("DELETE", "/team/connectors/:id", "team_connectors_disable", "turns one off"),
  allowed("POST", "/team/invites", "team_invites_create", "invites a person to the Workspace"),
  allowed("DELETE", "/team/invites/:id", "team_invites_revoke", "withdraws an invitation"),
  allowed("PATCH", "/team/members/:userId", "team_members_set_role", "changes a member's role"),
  allowed("DELETE", "/team/members/:userId", "team_members_remove", "removes a member"),
  allowed("PUT", "/team/models/:alias", "team_models_set", "offers a model"),
  allowed(
    "POST",
    "/team/skill-review/:skillId/versions/:version",
    "team_skill_reviews_decide",
    "decides a skill's review",
  ),
  allowed("PUT", "/site/branding", "site_branding_set", "changes the app's name"),
  allowed("PUT", "/site/budget", "site_budget_set", "sets the Site's budget"),
  allowed("PATCH", "/site/connectors/:id", "site_connectors_set_status", "turns one on or off"),
  allowed("POST", "/site/invites", "site_invites_create", "invites a person to the Site"),
  allowed("DELETE", "/site/invites/:id", "site_invites_revoke", "withdraws an invitation"),
  allowed("PATCH", "/site/models/catalog/:alias", "site_models_catalog_update", "edits a model"),
  allowed("POST", "/site/skill-blocklist", "site_skill_blocklist_add", "blocks a skill"),
  allowed("DELETE", "/site/skill-blocklist/:hash", "site_skill_blocklist_remove", "unblocks it"),
  allowed(
    "POST",
    "/site/skills/registry/:id/claim",
    "site_skill_reviews_claim",
    "takes on the review of a skill",
  ),
  allowed(
    "POST",
    "/site/skills/registry/:id/comments",
    "site_skill_reviews_comment",
    "comments on it",
  ),
  allowed(
    "POST",
    "/site/skills/registry/:id/decision",
    "site_skill_reviews_decide site_skill_reviews_reject_and_block",
    "decides it",
  ),
  allowed("POST", "/site/teams", "site_teams_create", "creates a Workspace"),
  allowed("POST", "/site/teams/:teamId/members", "site_team_members_add", "adds members to one"),
  allowed(
    "PATCH",
    "/site/teams/:teamId/members/:userId",
    "site_team_members_set_role",
    "changes a member's role",
  ),
  allowed(
    "DELETE",
    "/site/teams/:teamId/members/:userId",
    "site_team_members_remove",
    "removes a member",
  ),
  allowed("POST", "/site/users/:userId/deactivate", "site_users_deactivate", "deactivates a user"),
  allowed("POST", "/site/users/:userId/reactivate", "site_users_reactivate", "brings one back"),
];

/**
 * Decides access: asks every time. Internet access and Site grants, by an admin's agent. The
 * member's own request for internet access (`/egress/requests`) is not here. The test fails for an
 * entry whose tool `policy/kaiju-admin-guard.ts` doesn't make ask in every mode.
 */
export const DECIDES_ACCESS: readonly AllowedDelegatedWrite[] = [
  allowed("PUT", "/team/egress/domains/:domain", "team_egress_enable", "allows a host"),
  allowed("DELETE", "/team/egress/domains/:domain", "team_egress_disable", "stops allowing it"),
  allowed(
    "POST",
    "/team/egress/requests/:id",
    "team_egress_requests_decide",
    "decides a member's request for a host",
  ),
  allowed("POST", "/site/egress-ceiling", "site_egress_ceiling_add", "adds a host to the ceiling"),
  allowed(
    "PUT",
    "/site/egress-ceiling/:domain",
    "site_egress_ceiling_set",
    "puts a host in the ceiling or takes it out",
  ),
  allowed(
    "POST",
    "/site/egress-ceiling/requests/:teamId/:id/decision",
    "site_egress_requests_decide",
    "decides a Workspace's request for a host",
  ),
  allowed("PUT", "/site/roles/grants/:userId/:grant", "site_grants_give", "gives a Site grant"),
  allowed("DELETE", "/site/roles/grants/:userId/:grant", "site_grants_take", "takes one back"),
];

export const DELEGATED_WRITES_ALLOWED: readonly AllowedDelegatedWrite[] = [
  ...PREVIEWS,
  ...ADMIN_CHANGES,
  ...DECIDES_ACCESS,
];

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** `/team/connectors/:id` is a connector, not `/team/connectors/kaiju`, which is another route. */
const fits = (part: string, got: string | undefined): boolean =>
  /^:(?:id|\w+Id)$/.test(part)
    ? UUID.test(got ?? "")
    : part.startsWith(":")
      ? got !== ""
      : part === got;

/** The entry a request is allowed by, if any; `path` as requested, with `/v1`. */
export function allowedDelegatedWrite(
  method: string,
  path: string,
): AllowedDelegatedWrite | undefined {
  const got = path.split("/");
  return DELEGATED_WRITES_ALLOWED.find((a) => {
    const want = `/v1${a.path}`.split("/");
    return (
      a.method === method &&
      want.length === got.length &&
      want.every((part, i) => fits(part, got[i]))
    );
  });
}

/** Memory keeps the answer it has given agents since KOBE-650. */
const MEMORY = /^\/v1\/(?:site\/)?memory(?:\/|$)/;

/** 403 for a delegated session's write that is not on the list; a member's request passes. */
export const memberWritesOnly = () =>
  createMiddleware(async (c, next) => {
    if (
      SAFE_METHODS.has(c.req.method) ||
      delegationOf(c) === undefined ||
      allowedDelegatedWrite(c.req.method, c.req.path) !== undefined
    ) {
      return next();
    }
    return c.json(
      MEMORY.test(c.req.path)
        ? {
            code: "memory_not_allowed",
            message: "Agents never change memories: open Memory to change one.",
          }
        : {
            code: "member_session_required",
            message: "Only a member can do this, in Kaiju itself. An agent can't do it for them.",
          },
      403,
    );
  });
