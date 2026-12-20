import { WIDENING_SETTINGS, type WideningSetting } from "@kaiju/agent-file";
import { agentDraftChangesQuerySchema } from "@kaiju/protocol";
import { getMembership, sql, type KaijuDb } from "@kaiju/db";
import type { TeamVariables } from "../../authz/middleware.js";
import { teamRoleAllows } from "../../authz/permissions.js";
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { AgentAccess } from "../../agents/access.js";
import { agentDetail, etag, notFound } from "../../agents/http.js";
import { inLocation, type AgentLocation, type AgentRecord } from "../../agents/store.js";
import {
  createAgentDraftStream,
  readAgentDraftChange,
  type EditableDraft,
} from "../../agents/drafts/change-stream.js";
import { listHeld, type HeldChange } from "../../agents/drafts/held.js";
import { draftKeyOf } from "../../agents/drafts/keys.js";
import { restoreAgentDraft, undoAgentDraft } from "../../agents/drafts/restore.js";
import { listRevisions, revisionState, type RevisionRow } from "../../agents/drafts/revisions.js";
import { releaseIfEnded, type DraftError } from "../../agents/drafts/service.js";
import { turnState } from "../../agents/drafts/turn.js";
import { confirmWidening, dismissWidening } from "../../agents/drafts/widening.js";
import type { ServerDeps } from "../../deps.js";
import { SSE_HEADERS, nodeResponseDestroyer } from "../../http/sse.js";
import { delegationOf } from "../../kaiju-mcp/delegation.js";

/**
 * Agent draft revisions, Undo, held changes and live changes (KOBE-1030, Agent builder AGB-1,
 * spec docs/specs/agent-builder.md 5.2, 5.5), mounted under `/v1/agents` (team and personal
 * agents) and `/v1/site/gallery/agents` (gallery agents, site admins):
 *
 * - `GET  /:id/draft/revisions`              the kept revisions (newest first) and held changes
 * - `GET  /:id/draft/revisions/:rev`         one revision's state (frontmatter, prompt, memory)
 * - `POST /:id/draft/undo`                   one step back (`If-Match`), as a new revision
 * - `POST /:id/draft/revisions/:rev/restore` back to a kept revision (`If-Match`)
 * - `POST /:id/draft/held/:setting/confirm`  apply an agent's pending widening (member session)
 * - `POST /:id/draft/held/:setting/dismiss`  drop it (member session)
 * - `GET  /:id/draft/changes`                the `agent_draft.changed` SSE stream
 *
 * Every route answers only for an agent the caller may edit (today's rules, `agentAccess`);
 * anything else is a 404. A stale write answers 409 `stale_revision` with the current draft.
 * Confirm and Dismiss refuse a Kaiju MCP (agent) caller: only the member decides a widening.
 */

export interface DraftRouteTarget {
  readonly agent: AgentRecord;
  readonly location: AgentLocation;
  readonly access: AgentAccess;
}

export interface DraftRouteOptions {
  readonly db: KaijuDb;
  readonly deps: ServerDeps;
  /** The agent if the caller may see it (null → 404). */
  readonly resolve: (c: Context) => Promise<DraftRouteTarget | null>;
  readonly userId: (c: Context) => string;
  /** AC1: whether the caller may set Dangerous mode (team or site admin). */
  readonly mayDangerous: (c: Context) => boolean;
  /** The caller's active team: the stream then needs `?team=` naming it. */
  readonly activeTeam?: (c: Context) => string;
  /** Whether the stream's session and role still hold. */
  readonly revalidate: (c: Context) => () => Promise<boolean>;
}

const revSchema = z.coerce.number().int().positive().max(2147483647);
const settingSchema = z.enum(WIDENING_SETTINGS);

const ERRORS: Readonly<Record<DraftError["error"], readonly [number, string]>> = {
  not_found: [404, "No such agent."],
  archived: [409, "This agent is archived. Unarchive it to change it."],
  agent_turn: [409, "The agent is changing this draft. Try again when its turn ends."],
  stale_revision: [409, "Someone else changed this agent. Review the current draft and try again."],
  invalid_agent: [400, "The agent definition is not valid."],
  dangerous_forbidden: [
    403,
    "Only site and team admins can use the Dangerous approval mode. Choose another approval mode.",
  ],
  dangerous_from_chat: [403, "The Dangerous approval mode is never set from a conversation."],
  admin_required: [
    403,
    "This agent uses the Dangerous approval mode: only a team or site admin can confirm changes to its powers.",
  ],
  nothing_to_undo: [409, "There is nothing to undo."],
  no_such_revision: [404, "That revision is no longer kept."],
  no_such_change: [404, "There is no such pending change."],
};

/** The error answer; a stale write carries the current draft (AB-15). */
export function draftError(c: Context, e: DraftError, access: AgentAccess): Response {
  const [status, message] = ERRORS[e.error];
  const code =
    e.error === "not_found"
      ? "agent_not_found"
      : e.error === "archived"
        ? "agent_archived"
        : e.error;
  if (e.error === "stale_revision") {
    c.header("ETag", etag(e.agent));
    return c.json({ code, message, agent: agentDetail(e.agent, access) }, 409);
  }
  if (e.error === "invalid_agent") return c.json({ code, message, issues: e.issues }, 400);
  return c.json({ code, message }, status as 403);
}

const revisionJson = (r: RevisionRow, names: ReadonlyMap<string, string | null>) => ({
  rev: r.rev,
  author: { kind: r.authorKind, userId: r.authorUserId, name: names.get(r.authorUserId) ?? null },
  runId: r.runId,
  summary: r.summary,
  fields: r.fields,
  at: r.createdAt.toISOString(),
  restoredFrom: r.restoredFrom,
  squashed: r.squashed,
});

export const heldJson = (h: HeldChange) => ({
  field: h.field,
  kind: h.kind,
  value: h.value === undefined ? null : h.value,
  removed: h.value === undefined,
  author: { userId: h.authorUserId, name: h.authorName },
  runId: h.runId,
  classification: h.classification,
  at: h.createdAt.toISOString(),
});

const memberOnly = (c: Context): Response | null =>
  delegationOf(c) === undefined
    ? null
    : c.json(
        {
          code: "member_session_required",
          message: "Only the member decides this, in the agent builder.",
        },
        403,
      );

/** The If-Match revision, or null when missing or malformed. */
function ifMatch(c: Context): number | null {
  const m = /^(?:W\/)?"(\d{1,9})"$/.exec(c.req.header("if-match")?.trim() ?? "");
  return m?.[1] ? Number(m[1]) : null;
}

export function mountAgentDraftRoutes<E extends { Variables: object }>(
  app: Hono<E>,
  opts: DraftRouteOptions,
): void {
  const { db } = opts;

  /** The editable draft, with an ended turn released first; null → 404. */
  const editable = async (c: Context): Promise<DraftRouteTarget | null> => {
    const found = await opts.resolve(c);
    if (!found || !found.access.edit) return null;
    const agent = await releaseIfEnded(db, found.location, found.agent.id);
    return agent ? { ...found, agent } : null;
  };

  app.get("/:id/draft/revisions", async (c) => {
    const target = await editable(c);
    if (!target) return notFound(c);
    const { agent, location, access } = target;
    const key = draftKeyOf(location, agent.id);
    const { revisions, held, names } = await inLocation(db, location, async (tx) => {
      const revisions = await listRevisions(tx, key);
      const ids = [...new Set(revisions.map((r) => r.authorUserId))];
      const rows = ids.length
        ? await tx.execute<{ id: string; name: string | null }>(
            sql`SELECT id, name FROM users WHERE id IN ${ids}`,
          )
        : { rows: [] };
      return {
        revisions,
        held: await listHeld(tx, key),
        names: new Map(rows.rows.map((u) => [u.id, u.name])),
      };
    });
    c.header("ETag", etag(agent));
    return c.json({
      agent: agentDetail(agent, access),
      agentTurn: (await turnState(db, agent)).active,
      revisions: revisions.map((r) => revisionJson(r, names)),
      held: held.map(heldJson),
    });
  });

  app.get("/:id/draft/revisions/:rev", async (c) => {
    const rev = revSchema.safeParse(c.req.param("rev"));
    const target = rev.success ? await editable(c) : null;
    if (!rev.success || !target) return notFound(c);
    const key = draftKeyOf(target.location, target.agent.id);
    const state = await inLocation(db, target.location, async (tx) => {
      const row = (await listRevisions(tx, key)).find((r) => r.rev === rev.data);
      return row ? revisionState(tx, key, row) : null;
    });
    if (!state)
      return c.json({ code: "no_such_revision", message: ERRORS.no_such_revision[1] }, 404);
    return c.json({ rev: rev.data, ...state });
  });

  const putBack = async (c: Context, to: number | "undo") => {
    const target = await editable(c);
    if (!target) return notFound(c);
    const expected = ifMatch(c);
    if (expected === null)
      return c.json(
        { code: "if_match_required", message: "Send If-Match with the agent's ETag." },
        428,
      );
    const input = {
      userId: opts.userId(c),
      expectedRevision: expected,
      mayDangerous: opts.mayDangerous(c),
    };
    const result =
      to === "undo"
        ? await undoAgentDraft(db, target.location, target.agent.id, input)
        : await restoreAgentDraft(db, target.location, target.agent.id, input, to);
    if (!result.ok) return draftError(c, result, target.access);
    c.header("ETag", etag(result.agent));
    return c.json({
      restoredFrom: result.restoredFrom,
      agent: agentDetail(result.agent, target.access),
    });
  };

  app.post("/:id/draft/undo", (c) => putBack(c, "undo"));
  app.post("/:id/draft/revisions/:rev/restore", (c) => {
    const rev = revSchema.safeParse(c.req.param("rev"));
    return rev.success ? putBack(c, rev.data) : notFound(c);
  });

  const decide = async (c: Context, confirm: boolean) => {
    const refused = memberOnly(c);
    if (refused) return refused;
    const setting = settingSchema.safeParse(c.req.param("setting"));
    const target = setting.success ? await editable(c) : null;
    if (!setting.success || !target)
      return setting.success
        ? notFound(c)
        : c.json({ code: "no_such_change", message: ERRORS.no_such_change[1] }, 404);
    const s: WideningSetting = setting.data;
    const result = confirm
      ? await confirmWidening(db, target.location, target.agent.id, s, {
          userId: opts.userId(c),
          mayDangerous: opts.mayDangerous(c),
          expectedRevision: ifMatch(c) ?? undefined,
        })
      : await dismissWidening(db, target.location, target.agent.id, s);
    if (!result.ok) return draftError(c, result, target.access);
    c.header("ETag", etag(result.agent));
    return c.json({ agent: agentDetail(result.agent, target.access) });
  };

  app.post("/:id/draft/held/:setting/confirm", (c) => decide(c, true));
  app.post("/:id/draft/held/:setting/dismiss", (c) => decide(c, false));

  app.get("/:id/draft/changes", async (c) => {
    const target = await opts.resolve(c);
    if (!target || !target.access.edit) return notFound(c);
    if (opts.activeTeam) {
      const query = agentDraftChangesQuerySchema.safeParse(c.req.query());
      if (!query.success)
        return c.json({ code: "invalid_request", message: "Send ?team=<your active team>." }, 400);
      const active = opts.activeTeam(c);
      if (query.data.team !== active)
        return c.json(
          {
            code: "team_mismatch",
            message: "Your active team changed in another tab. Reload to continue.",
            activeTeamId: active,
          },
          409,
        );
    }
    const userId = opts.userId(c);
    const { hub, timings } = opts.deps.eventStream;
    const release = hub.acquireWorkspaceSlot(userId);
    if (!release)
      return c.json(
        { code: "too_many_streams", message: "Too many pages follow changes. Close a tab." },
        429,
      );
    const resolve: EditableDraft = async () => {
      const found = await opts.resolve(c);
      return found && found.access.edit ? { agent: found.agent, location: found.location } : null;
    };
    const body = createAgentDraftStream({
      userId,
      agentId: target.agent.id,
      hub,
      timings,
      onEnd: release,
      abortConnection: nodeResponseDestroyer(c.env),
      read: () => readAgentDraftChange(db, target.agent.id, resolve),
      revalidate: opts.revalidate(c),
    });
    return new Response(body, { status: 200, headers: SSE_HEADERS });
  });
}

/** A save held while an agent turn holds the draft (202): the draft as it is and what waits. */
export function heldResponse(
  c: Context,
  agent: AgentRecord,
  access: AgentAccess,
  held: readonly string[],
): Response {
  c.header("ETag", etag(agent));
  return c.json({ agent: agentDetail(agent, access), held, agentTurn: true }, 202);
}

/**
 * The live stream's recheck for a team or personal agent (the skill draft stream's rule): the
 * browser session is still live and the caller's role in the team unchanged. Only the SSE stream
 * reads the session; the other draft routes never do (Kaiju MCP delegation, KOBE-619).
 */
export function teamStreamRevalidate(
  db: KaijuDb,
  c: Context<{ Variables: TeamVariables }>,
): () => Promise<boolean> {
  const sessionId = c.get("sessionId");
  const teamId = c.get("team").id;
  const userId = c.get("user").id;
  const role = c.get("team").role;
  return async () => {
    const live = await db.execute<{ live: boolean }>(
      sql`SELECT EXISTS (SELECT 1 FROM sessions WHERE id = ${sessionId}
                          AND expires_at > now()) AS live`,
    );
    if (live.rows[0]?.live !== true) return false;
    const now = await getMembership(db, teamId, userId);
    // A changed role changes who may edit a team agent: end, the client reconnects.
    return now === role && teamRoleAllows(now, "team.chat");
  };
}
