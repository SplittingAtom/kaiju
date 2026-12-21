import { Hono, type Context } from "hono";
import { agentWarnings, isDangerousMode } from "@kaiju/agent-file";
import { sql } from "@kaiju/db";
import { z } from "zod";
import { GALLERY_ADMIN_ACCESS } from "../agents/access.js";
import {
  agentBodyLimit,
  agentDetail,
  agentSummary,
  archivedConflict,
  etag,
  exportResponse,
  ifMatchRevision,
  notFound,
  readAgentInput,
} from "../agents/http.js";
import { evalView } from "../agents/eval/routes.js";
import { currentGalleryScores, galleryScoreView } from "../agents/eval/gallery-scores.js";
import { startGalleryEval } from "../agents/eval/gallery-start.js";
import { siteRoleAllows } from "../authz/permissions.js";
import { hostTeam, teamNameOf } from "../agents/orbit-gate/host-team.js";
import type { EvalRunner } from "../agents/eval/service.js";
import { agentIdSchema, updateMetaSchema } from "../agents/schemas.js";
import { findAgent, listAgents, type AgentLocation, type AgentRecord } from "../agents/store.js";
import { mountVersionRoutes } from "../agents/version-routes.js";
import { saveMemberDraft } from "../agents/drafts/service.js";
import { draftError, heldResponse, mountAgentDraftRoutes } from "./agents/drafts.js";
import type { AuthVariables } from "../auth/session.js";
import { recordAuditAfter } from "../audit/record.js";
import { requireSitePermission } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import {
  clearCustomized,
  compareWithRepository,
  galleryState,
  galleryStates,
  markCustomized,
  repositoryDefinition,
  type GalleryState,
} from "../gallery/customization.js";
import { briefCache, galleryMetrics } from "../gallery/metrics.js";
import { seedGalleryAgent } from "../gallery/seed.js";
import { listGalleryConnectors } from "../connectors/team-store.js";
import { listCatalog } from "../models/admin-store.js";
import { logger } from "../logger.js";
import { DANGEROUS_FORBIDDEN, mayUseDangerousMode } from "../policy/dangerous-mode.js";
import { invalidRequest, param, readJson } from "../http/request.js";

const GALLERY: AgentLocation = { scope: "gallery" };
/** KOBE-1038 (AB-20): `confirmOrbit` after the estimate (409 `orbit_confirm_required` without). */
export const bodySchema = z
  .object({ teamId: z.uuid(), confirmOrbit: z.literal(true).optional() })
  .strict();

/** Site admins edit and publish gallery agents (KOBE-494); suspension stays per team. */
const GALLERY_EDITOR_ACCESS = {
  ...GALLERY_ADMIN_ACCESS,
  edit: true,
  publish: true,
} as const;

const NOT_CUSTOMIZED = {
  code: "not_customized",
  message: "This gallery agent already follows the repository definition.",
} as const;

const readOnly = (c: Context) =>
  c.json(
    {
      code: "gallery_read_only",
      message:
        "Gallery agents come from the repository's definitions: they can be edited and published here, not created, deleted, suspended or unarchived.",
    },
    405,
  );

/** The agent with its definition and where it stands against the repo (KOBE-494). */
function galleryResponse(c: Context, agent: AgentRecord, gallery: GalleryState | null) {
  c.header("ETag", etag(agent));
  return c.json({
    agent: { ...agentDetail(agent, GALLERY_EDITOR_ACCESS), gallery },
    warnings: agentWarnings(agent.frontmatter),
  });
}

/**
 * Gallery agents for site admins (spec D6, D19, D21; §6.1 `/v1/site/gallery`). Seeded from
 * definitions in the repo at install and upgrade (`gallery/seed.ts`, KOBE-87). Since KOBE-494
 * (D19/D21 amended by Chris 2026-10-23) site admins save drafts and publish them here (new
 * immutable versions, D19); the first edit marks the agent Customized, which the seed then skips,
 * and Reset to repository re-attaches it. `site.gallery.manage` is checked on every request.
 * Creating, deleting, suspending and unarchiving still answer 405 `gallery_read_only`; teams use
 * gallery agents through `/v1/agents` and fork them.
 */
export function siteGalleryRoutes(
  deps: ServerDeps,
  evalOptions: { readonly runner?: EvalRunner } = {},
): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const db = deps.database.db;
  app.use(requireSitePermission("site.gallery.manage"));

  async function galleryAgent(c: Context): Promise<AgentRecord | null> {
    const id = param(c, "id", agentIdSchema);
    return id.success ? findAgent(db, GALLERY, id.data) : null;
  }

  app.get("/", async (c) => {
    const [agents, states] = await Promise.all([listAgents(db, GALLERY), galleryStates(db)]);
    return c.json({
      agents: agents.map((a) => ({
        ...agentSummary(a, GALLERY_EDITOR_ACCESS),
        gallery: states.get(a.id) ?? null,
      })),
    });
  });

  // Published Orbit scores (KOBE-94), before "/:id".
  app.get("/scores", async (c) => {
    const scores = await currentGalleryScores(db);
    return c.json({ scores: scores.map(galleryScoreView) });
  });

  // Site-wide 30-day usage per gallery agent (KOBE-891): counts only, cached for a minute.
  const metrics = briefCache(() => galleryMetrics(db));
  app.get("/metrics", async (c) => c.json(await metrics()));

  // What the gallery agent editor offers (KOBE-494): the site's models and active connectors.
  app.get("/builder-options", async (c) => {
    const [catalog, connectors] = await Promise.all([listCatalog(db), listGalleryConnectors(db)]);
    return c.json({
      models: {
        models: catalog.map((m) => ({ ...m, enabled: true, is_default: false })),
        default: null,
      },
      connectors,
    });
  });

  app.get("/:id", async (c) => {
    const agent = await galleryAgent(c);
    return agent ? galleryResponse(c, agent, await galleryState(db, agent.id)) : notFound(c);
  });

  app.get("/:id/export", async (c) => {
    const agent = await galleryAgent(c);
    if (!agent) return notFound(c);
    await recordAuditAfter(db, {
      action: "agent.exported",
      target: { agentId: agent.id, scope: "gallery", slug: agent.slug },
    });
    return exportResponse(c, agent);
  });

  /**
   * Runs the Orbit eval for the agent's current version (KOBE-94) in `teamId`, a team the caller
   * belongs to (its namespace and model budget). 202; the score appears in `/scores` when done.
   */
  app.post("/:id/eval", async (c) => {
    const agent = await galleryAgent(c);
    if (!agent) return notFound(c);
    const body = bodySchema.safeParse(await readJson(c, null));
    if (!body.success) return invalidRequest(c, "Send { teamId }: the team to run the eval in.");
    const started = await startGalleryEval({
      db,
      runner: evalOptions.runner,
      background: deps.background,
      userId: c.get("user").id,
      teamId: body.data.teamId,
      agent,
      confirmed: body.data.confirmOrbit === true,
    });
    if (!started.ok) {
      return c.json(
        {
          code: started.code,
          message: started.message,
          ...(started.estimate ? { estimate: started.estimate } : {}),
        },
        started.status,
      );
    }
    return c.json(
      {
        eval: evalView(started.eval),
        message: "Evaluating: the score is published when the eval finishes.",
      },
      202,
    );
  });

  mountEditRoutes(app, deps, evalOptions);
  app.on(["POST", "PUT", "PATCH", "DELETE"], "*", readOnly);

  return app;
}

/**
 * Draft save, publish, versions, Compare and Reset to repository (KOBE-494), reusing the team
 * agents' store and version routes at gallery scope.
 */
function mountEditRoutes(
  app: Hono<{ Variables: AuthVariables }>,
  deps: ServerDeps,
  evalOptions: { readonly runner?: EvalRunner } = {},
): void {
  const db = deps.database.db;
  const mayDangerous = (c: Context<{ Variables: AuthVariables }>) =>
    mayUseDangerousMode(null, c.get("siteRole"));

  async function galleryAgent(c: Context): Promise<AgentRecord | null> {
    const id = param(c, "id", agentIdSchema);
    return id.success ? findAgent(db, GALLERY, id.data) : null;
  }

  app.put("/:id", agentBodyLimit, async (c) => {
    const agent = await galleryAgent(c);
    if (!agent) return notFound(c);
    const ifMatch = ifMatchRevision(c);
    if (!ifMatch.ok) return ifMatch.response;
    const input = await readAgentInput(c);
    if (!input.ok) return input.response;
    const meta = updateMetaSchema.safeParse(input.meta);
    if (!meta.success) {
      return invalidRequest(c, "Send only frontmatter, prompt and memory; slugs can't change.");
    }
    if (isDangerousMode(input.definition.frontmatter) && !mayDangerous(c)) {
      return c.json(DANGEROUS_FORBIDDEN, 403);
    }
    const userId = c.get("user").id;
    // KOBE-1030: a revision per save; held per field while an agent turn holds the draft.
    const result = await saveMemberDraft(db, GALLERY, agent.id, {
      userId,
      state: input.definition,
      memory: meta.data.memory,
      expectedRevision: ifMatch.revision,
      source: input.source,
      afterWrite: (tx) => markCustomized(tx, agent.id, userId),
    });
    if (!result.ok) return draftError(c, result, GALLERY_EDITOR_ACCESS);
    if (result.held.length > 0) {
      // The edit is the admin's: the seed must not overwrite it once it is applied.
      await db.transaction((tx) => markCustomized(tx, agent.id, userId));
      return heldResponse(c, result.agent, GALLERY_EDITOR_ACCESS, result.held);
    }
    return galleryResponse(c, result.agent, await galleryState(db, agent.id));
  });

  // Agent builder (KOBE-1030): revisions, Undo, held changes and the live stream.
  mountAgentDraftRoutes(app, {
    db,
    deps,
    resolve: async (c) => {
      const found = await galleryAgent(c);
      return found ? { agent: found, location: GALLERY, access: GALLERY_EDITOR_ACCESS } : null;
    },
    userId: (c) => (c as Context<{ Variables: AuthVariables }>).get("user").id,
    mayDangerous: (c) => mayDangerous(c as Context<{ Variables: AuthVariables }>),
    revalidate: (raw) => {
      const c = raw as Context<{ Variables: AuthVariables }>;
      const sessionId = c.get("sessionId");
      const userId = c.get("user").id;
      // A site role (owner or admin) is what site.gallery.manage needs.
      return async () => {
        const res = await db.execute<{ ok: boolean }>(
          sql`SELECT EXISTS (SELECT 1 FROM sessions WHERE id = ${sessionId} AND expires_at > now())
                 AND EXISTS (SELECT 1 FROM site_roles WHERE user_id = ${userId}) AS ok`,
        );
        return res.rows[0]?.ok === true;
      };
    },
  });

  app.get("/:id/compare", async (c) => {
    const agent = await galleryAgent(c);
    if (!agent) return notFound(c);
    const compared = await compareWithRepository(db, agent.id, agent.currentVersion);
    return compared ? c.json(compared) : notFound(c);
  });

  /** Clears the marker and seeds the repo's definition now (a new published version). */
  app.post("/:id/reset", async (c) => {
    const agent = await galleryAgent(c);
    if (!agent) return notFound(c);
    if (agent.archivedAt) return archivedConflict(c);
    if (!(await clearCustomized(db, agent.id))) return c.json(NOT_CUSTOMIZED, 409);
    const state = await galleryState(db, agent.id);
    const definition = state?.key ? repositoryDefinition(state.key) : null;
    if (definition) {
      try {
        await seedGalleryAgent(db, definition);
      } catch (err) {
        // Re-attached all the same: the next start seeds it.
        logger.error({ err, agentId: agent.id }, "gallery agent could not be reset now");
      }
    }
    const fresh = await findAgent(db, GALLERY, agent.id);
    return fresh ? galleryResponse(c, fresh, await galleryState(db, agent.id)) : notFound(c);
  });

  // Unarchiving stays closed (archived gallery agents stay as they are).
  app.post("/:id/unarchive", readOnly);
  mountVersionRoutes(app, {
    db,
    limits: deps.agentLimits,
    resolve: async (c) => {
      const agent = await galleryAgent(c);
      return agent ? { agent, location: GALLERY, access: GALLERY_EDITOR_ACCESS } : null;
    },
    userId: (c) => (c as Context<{ Variables: AuthVariables }>).get("user").id,
    mayUseDangerousMode: (c) => mayDangerous(c as Context<{ Variables: AuthVariables }>),
    afterPublish: (c, found) => (tx) =>
      markCustomized(
        tx,
        found.agent.id,
        (c as Context<{ Variables: AuthVariables }>).get("user").id,
      ),
    // KOBE-1033: a gallery version reaches the site, so it needs Orbit (or an override); it runs
    // in a Workspace the Site admin names (`orbitTeamId`), as gallery evals do (KOBE-94).
    evals: {
      runner: evalOptions.runner,
      get background() {
        return deps.background;
      },
      team: async (c, requested) =>
        requested === undefined
          ? null
          : hostTeam(db, (c as Context<{ Variables: AuthVariables }>).get("user").id, requested),
      teamName: (teamId) => teamNameOf(db, teamId),
      teamScores: false,
    },
    mayOverrideOrbit: (c) =>
      siteRoleAllows(
        (c as Context<{ Variables: AuthVariables }>).get("siteRole"),
        "site.agents.orbit_override",
      ),
  });
}
