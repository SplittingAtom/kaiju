import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  AGENT_ROSTER_ERROR_STATUS,
  AGENT_ROSTER_WRITE_RATE,
  agentRosterQuerySchema,
  agentRosterTargetSchema,
  assignAgentRequestSchema,
  updateAgentRosterEntryRequestSchema,
  type AgentRosterErrorCode,
} from "@kaiju/protocol";
import { teamStateOf, withTeam } from "@kaiju/db";
import { WORKSPACE_PENDING_DELETION, workspaceNotActiveBody } from "../authz/workspace-state.js";
import type { RosterActor, RosterTarget, SiteRosterActor } from "../agents/access.js";
import { entryView, teamEntry } from "../agents/roster.js";
import { decodeCursor, listRoster } from "../agents/roster-list.js";
import {
  assignAgent,
  setTeamSuspension,
  updateEntry,
  withdrawAgent,
  type AdminUpdate,
} from "../agents/roster-writes.js";
import { agentIdSchema } from "../agents/schemas.js";
import { setAgentStatus, findAgent } from "../agents/store.js";
import type { AuthVariables } from "../auth/session.js";
import { requireSitePermission, requireTeam, type TeamVariables } from "../authz/middleware.js";
import { siteRoleAllows, teamRoleAllows } from "../authz/permissions.js";
import type { ServerDeps } from "../deps.js";
import { hitRateLimit } from "../rate-limit.js";
import { mountSiteAdopt, mountTeamAdopt } from "./agent-transfer.js";
import { param, parseBody } from "../http/request.js";
import type { EvalRunner } from "../agents/eval/service.js";
import { readPublishMinOrbitScore } from "../agents/orbit-gate/min-score.js";
import type { OrbitGate } from "../agents/roster-writes.js";
import { NO_EVALUATOR_SHARE_MESSAGE } from "../agents/orbit-gate/sharing.js";

/**
 * Agent roster routes (KOBE-566, spec agents-roster AR16 without fork, transfer and adopt):
 * `GET /v1/agents/roster`, `POST|DELETE /v1/agents/:id/assignments[/:target]` (mounted inside the
 * agent routes, after `requireTeam`), `PUT /v1/team/agent-roster/:agentId` (team admins) and
 * `PUT /v1/site/agent-roster/:agentId` (site admins). Writes are rate-limited per user
 * ({@link AGENT_ROSTER_WRITE_RATE}) and audited; the §5 matrix lives in `agents/access.ts`.
 */

type TeamCtx = Context<{ Variables: TeamVariables }>;

const uuidQuery = z.uuid().optional();

const MESSAGES: Record<AgentRosterErrorCode, string> = {
  invalid_request: "Check the request and try again.",
  forbidden: "You can't change this roster entry.",
  agent_not_found: "No such agent.",
  roster_entry_not_found: "This agent is not on that roster.",
  version_not_found: "This agent has no such published version.",
  agent_archived: "This agent is archived. Unarchive it first.",
  already_on_roster: "This agent is already on that roster (or proposed there).",
  invalid_transition: "That change isn't possible from the entry's current state.",
  roster_limit: "This roster is full (200 assigned agents, 200 proposals). Remove one first.",
  agent_rostered: "This agent is on a roster or proposed to one. Withdraw it first.",
  agent_bound_to_team: "This agent is bound to its team: it can't be assigned elsewhere.",
  agent_not_published: "Publish the agent before proposing it to the site.",
  version_rule_not_allowed: "Only the roster's admins pin a version. Assign it following latest.",
  orbit_check_required:
    "That version has no passing Orbit check under the Site minimum. Run Orbit on it first.",
  orbit_unavailable: NO_EVALUATOR_SHARE_MESSAGE,
  rate_limited: "Too many roster changes. Try again in a few minutes.",
  transfer_not_found: "There is no pending transfer of this agent for you.",
  transfer_recipient_invalid: "Transfer the agent to another active member of this team.",
  slug_taken: "The new owner already has an agent with that slug.",
  limit_reached: "The new owner has reached the agent limit. Delete an agent first.",
};

export function rosterError(c: Context, code: AgentRosterErrorCode, message?: string) {
  return c.json({ code, message: message ?? MESSAGES[code] }, AGENT_ROSTER_ERROR_STATUS[code]);
}

/**
 * A refused roster write; `orbit_check_required` names the version to run Orbit on (KOBE-1033,
 * Agent builder 5.9: the UI offers "Run Orbit on vN").
 */
export function rosterFailure(
  c: Context,
  result: { readonly error: AgentRosterErrorCode; readonly version?: number },
  message?: string,
) {
  if (result.error === "orbit_unavailable" && result.version !== undefined) {
    return c.json(
      {
        code: result.error,
        message: NO_EVALUATOR_SHARE_MESSAGE,
        version: result.version,
        canOverride: true,
      },
      AGENT_ROSTER_ERROR_STATUS[result.error],
    );
  }
  if (result.error === "orbit_check_required" && result.version !== undefined) {
    return c.json(
      {
        code: result.error,
        message:
          `v${result.version} has no passing Orbit check under the Site minimum. ` +
          `Run Orbit on v${result.version}, then try again.`,
        version: result.version,
      },
      AGENT_ROSTER_ERROR_STATUS[result.error],
    );
  }
  return rosterError(c, result.error, message);
}

/** The Site Orbit gate on assignments (KOBE-1033): with or without an evaluator on the site. */
export async function orbitGateOf(
  deps: ServerDeps,
  runner: EvalRunner | undefined,
): Promise<OrbitGate> {
  return {
    minScore: await readPublishMinOrbitScore(deps.database.db),
    available: runner?.available === true,
  };
}

const siteAdmin = (c: TeamCtx) => siteRoleAllows(c.get("siteRole"), "site.gallery.manage");

export const teamActor = (c: TeamCtx): RosterActor => ({
  userId: c.get("user").id,
  role: c.get("team").role,
  teamId: c.get("team").id,
  siteAdmin: siteAdmin(c),
});

/** One roster write per call against the user's budget; false once over it (429). */
export const withinRate = (deps: ServerDeps, userId: string) =>
  hitRateLimit(deps.database.db, `agent-roster:${userId}`, AGENT_ROSTER_WRITE_RATE);

/** Roster reads and the owner's assignments, mounted inside `agentRoutes` before `/:id`. */
export function mountAgentRosterRoutes(
  app: Hono<{ Variables: TeamVariables }>,
  deps: ServerDeps,
  orbit?: EvalRunner,
): void {
  const db = deps.database.db;

  app.get("/roster", async (c) => {
    const query = agentRosterQuerySchema.safeParse(c.req.query());
    if (!query.success)
      return rosterError(c, "invalid_request", "tab must be personal, team or site.");
    const cursor = query.data.cursor === undefined ? null : decodeCursor(query.data.cursor);
    if (query.data.cursor !== undefined && cursor === null) {
      return rosterError(c, "invalid_request", "cursor must be a previous nextCursor.");
    }
    return c.json(
      await listRoster(db, teamActor(c), {
        tab: query.data.tab,
        cursor,
        ...(query.data.limit ? { limit: query.data.limit } : {}),
      }),
    );
  });

  app.post("/:id/assignments", async (c) => {
    const id = param(c, "id", agentIdSchema);
    const body = await parseBody(c, assignAgentRequestSchema);
    if (!body)
      return rosterError(
        c,
        "invalid_request",
        "Give target (team or site) and optionally versionRule.",
      );
    if (!id.success) return rosterError(c, "agent_not_found");
    if (!(await withinRate(deps, c.get("user").id))) return rosterError(c, "rate_limited");
    const result = await assignAgent(db, teamActor(c), {
      agentId: id.data,
      target: body.target,
      versionRule: body.versionRule,
      orbit: await orbitGateOf(deps, orbit),
    });
    if (!result.ok) return rosterFailure(c, result);
    return c.json(
      { entry: entryView(result.value.entry) },
      result.value.mode === "direct" ? 201 : 202,
    );
  });

  app.delete("/:id/assignments/:target", async (c) => {
    const id = param(c, "id", agentIdSchema);
    const target = param(c, "target", agentRosterTargetSchema);
    if (!target.success) return rosterError(c, "invalid_request", "target must be team or site.");
    // The owner may withdraw from another team's roster (one they left): `?teamId=`.
    const teamId = uuidQuery.safeParse(c.req.query("teamId"));
    if (!teamId.success || (teamId.data && target.data === "site")) {
      return rosterError(c, "invalid_request", "teamId must be a team id, for target team only.");
    }
    if (!id.success) return rosterError(c, "agent_not_found");
    if (!(await withinRate(deps, c.get("user").id))) return rosterError(c, "rate_limited");
    const actor = teamActor(c);
    // Another team's roster is read-only once that Workspace is in deletion (KOBE-789 review L3).
    if (teamId.data && teamId.data !== actor.teamId) {
      const state = await teamStateOf(db, teamId.data);
      if (state !== null && state !== "active") {
        return c.json(workspaceNotActiveBody(state), WORKSPACE_PENDING_DELETION.status);
      }
    }
    const result = await withdrawAgent(
      db,
      actor,
      id.data,
      target.data,
      teamId.data ?? actor.teamId,
    );
    if (!result.ok) return rosterError(c, result.error);
    return c.json({ entry: entryView(result.value) });
  });
}

/** Parses an admin's PUT; a Response when it is refused before any work. */
async function readAdminUpdate(
  c: Context,
  deps: ServerDeps,
  target: RosterTarget,
): Promise<AdminUpdate | Response> {
  const id = param(c, "agentId", agentIdSchema);
  const body = await parseBody(c, updateAgentRosterEntryRequestSchema);
  if (!body) {
    return rosterError(
      c,
      "invalid_request",
      "Give state (active, removed or suspended), and optionally versionRule and note.",
    );
  }
  if (!id.success) return rosterError(c, "agent_not_found");
  if (!(await withinRate(deps, (c as Context<{ Variables: AuthVariables }>).get("user").id))) {
    return rosterError(c, "rate_limited");
  }
  return {
    agentId: id.data,
    target,
    state: body.state,
    versionRule: body.versionRule,
    note: body.note,
  };
}

/**
 * `PUT /v1/team/agent-roster/:agentId` (team admins): approve, decline, pin, update, remove,
 * suspend and resume a team entry. Without a team entry, `suspended`/`active` suspends or resumes
 * for this team a team-owned agent (its status) or a site-wide one (`team_agent_suspensions`, AR9).
 */
export function teamAgentRosterRoutes(
  deps: ServerDeps,
  orbit?: EvalRunner,
): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  app.use(requireTeam(deps));

  app.put("/:agentId", async (c) => {
    const actor = teamActor(c);
    if (!teamRoleAllows(actor.role, "team.agents.manage")) {
      return rosterError(c, "forbidden", "Only team admins change the team roster.");
    }
    const update = await readAdminUpdate(c, deps, "team");
    if (update instanceof Response) return update;
    // `?expectedSuspended=true|false` (KOBE-621): suspend or resume for this team only while the
    // team's suspension is still the approved before-state (never an entry decision).
    const expectedRaw = c.req.query("expectedSuspended");
    if (expectedRaw !== undefined)
      return conditionalSuspension(c, deps, actor, update, expectedRaw);
    const result = await updateEntry(db, actor, {
      ...update,
      orbit: await orbitGateOf(deps, orbit),
    });
    if (result)
      return result.ok ? c.json({ entry: entryView(result.value) }) : rosterFailure(c, result);
    if (update.state === "removed" || update.versionRule !== undefined) {
      return rosterError(c, "roster_entry_not_found");
    }
    const suspended = update.state === "suspended";
    const owned = await findAgent(db, { scope: "team", teamId: actor.teamId }, update.agentId);
    if (owned) {
      await setAgentStatus(
        db,
        { scope: "team", teamId: actor.teamId },
        owned.id,
        suspended ? "suspended" : "active",
      );
      return c.json({ agentId: owned.id, suspendedHere: suspended });
    }
    const here = await setTeamSuspension(db, actor, update.agentId, suspended);
    if (here.ok) return c.json(here.value);
    const error = here.error;
    // Only with an expected suspension (not given here).
    if (error === "changed_since_approval") return c.json(CHANGED, 409);
    // Neither an entry of this roster nor a site-wide agent the team runs.
    return rosterError(c, error === "agent_not_found" ? "roster_entry_not_found" : error);
  });

  // Adopt an entry into a team-owned agent (KOBE-568, AR10).
  mountTeamAdopt(app, deps, orbit);
  return app;
}

const CHANGED = {
  code: "changed_since_approval",
  message: "The agent's suspension changed meanwhile; nothing was changed.",
} as const;

/**
 * A team suspension or resume conditional on the current one (KOBE-621): a team-owned agent's own
 * status, or this team's suspension of a site-wide agent; a 409 `changed_since_approval` when it
 * is not the opposite of the change.
 */
async function conditionalSuspension(
  c: TeamCtx,
  deps: ServerDeps,
  actor: RosterActor,
  update: AdminUpdate,
  expectedRaw: string,
) {
  const db = deps.database.db;
  const suspended = update.state === "suspended";
  const expected = expectedRaw === "true" ? true : expectedRaw === "false" ? false : undefined;
  if (
    update.state === "removed" ||
    update.versionRule !== undefined ||
    expected === undefined ||
    expected === suspended
  ) {
    return rosterError(c, "invalid_request", "expectedSuspended is the opposite of the change.");
  }
  // The entry first, as the console's own request reads it (`updateEntry`): a proposal is decided,
  // never suspended. The console answers its suspend `roster_entry_not_found` (nothing runs here
  // to suspend), and so does this; a resume approved against "suspended" does not hold for a
  // proposal (the console's would approve it), so it is refused as changed.
  const entry = await withTeam(db, actor.teamId, (tx) =>
    teamEntry(tx, actor.teamId, update.agentId),
  );
  if (entry?.state === "proposed") {
    return suspended ? rosterError(c, "roster_entry_not_found") : c.json(CHANGED, 409);
  }
  const location = { scope: "team" as const, teamId: actor.teamId };
  const owned = await findAgent(db, location, update.agentId);
  if (owned) {
    const from = expected ? "suspended" : "active";
    const to = suspended ? "suspended" : "active";
    const done = await setAgentStatus(db, location, owned.id, to, from);
    return done === null
      ? c.json(CHANGED, 409)
      : c.json({ agentId: owned.id, suspendedHere: suspended });
  }
  const here = await setTeamSuspension(db, actor, update.agentId, suspended, expected);
  if (here.ok) return c.json(here.value);
  const error = here.error;
  if (error === "changed_since_approval") return c.json(CHANGED, 409);
  return rosterError(c, error === "agent_not_found" ? "roster_entry_not_found" : error);
}

/** `PUT /v1/site/agent-roster/:agentId` (site admins): the same decisions for the site roster. */
export function siteAgentRosterRoutes(
  deps: ServerDeps,
  orbit?: EvalRunner,
): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const db = deps.database.db;
  app.use(requireSitePermission("site.gallery.manage"));

  app.put("/:agentId", async (c) => {
    const update = await readAdminUpdate(c, deps, "site");
    if (update instanceof Response) return update;
    const actor: SiteRosterActor = { userId: c.get("user").id, siteAdmin: true };
    const result = await updateEntry(db, actor, {
      ...update,
      orbit: await orbitGateOf(deps, orbit),
    });
    if (!result) return rosterError(c, "roster_entry_not_found");
    return result.ok ? c.json({ entry: entryView(result.value) }) : rosterFailure(c, result);
  });

  // Adopt an entry into a site-owned gallery agent (KOBE-568, AR10).
  mountSiteAdopt(app, deps, orbit);
  return app;
}
