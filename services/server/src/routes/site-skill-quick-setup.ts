import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  listMemberships,
  quickSetupTeams,
  QuickSetupRoleError,
  QuickSetupTeamError,
  SetupModeOffError,
} from "@kaiju/db";
import type { AuthVariables } from "../auth/session.js";
import { requireSitePermission } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { readJson } from "../http/request.js";
import { logger } from "../logger.js";
import { applyBatch } from "../skills/quick-setup/apply.js";
import { catalogTiles, mineTiles, teamTiles } from "../skills/quick-setup/columns.js";
import { previewBatch, type QuickSetupDeps } from "../skills/quick-setup/evaluate.js";
import { currentSetupMode } from "../skills/quick-setup/mode.js";
import { batchSchema } from "../skills/quick-setup/types.js";
import { PostgresSkillStore } from "../skills/skill-store.js";

type Ctx = Context<{ Variables: AuthVariables }>;

const SETUP_MODE_OFF = {
  code: "setup_mode_off",
  message: "Setup mode is off: turn it on in Site console → Settings.",
} as const;

/**
 * Skills QuickSetup (KOBE-993; `/v1/site/skills/quick-setup`): Site admins only, and (but for the
 * status) only while Setup mode is on. `status` (the Skills page link and the Site console banner);
 * `teams` (every working Workspace, QS-1, with whether the admin is a member); `columns` (Catalog,
 * one Workspace, Mine); `preview` (each staged change's scan, generated kaiju.skill.yaml and
 * refusal) and `apply` (each change in its own transaction, results per change, QS-6).
 */
export function siteSkillQuickSetupRoutes(deps: ServerDeps): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const db = deps.database.db;
  app.use("*", requireSitePermission("site.skills.catalog.manage"));

  const kit = (): QuickSetupDeps | null =>
    deps.blobs ? { db, blobs: deps.blobs, store: new PostgresSkillStore(db, deps.blobs) } : null;
  const actor = (c: Ctx) => ({ userId: c.get("user").id, siteRole: c.get("siteRole") });

  /** Answers 409 while Setup mode is off; switches off a run-out one first (audited). */
  async function guard(c: Ctx): Promise<Response | null> {
    return (await currentSetupMode(db)).on ? null : c.json(SETUP_MODE_OFF, 409);
  }

  function failure(c: Ctx, err: unknown) {
    if (err instanceof SetupModeOffError) return c.json(SETUP_MODE_OFF, 409);
    if (err instanceof QuickSetupTeamError)
      return c.json({ code: "team_not_found", message: "No such Workspace." }, 404);
    if (err instanceof QuickSetupRoleError) {
      logger.error({ err }, "skills quick setup: the database role is missing or not granted");
      return c.json({ code: err.code, message: err.message }, 503);
    }
    throw err;
  }

  app.get("/status", async (c) => c.json(await currentSetupMode(db)));

  app.get("/teams", async (c) => {
    const off = await guard(c);
    if (off) return off;
    const all = await quickSetupTeams(db);
    const mine = new Set((await listMemberships(db, c.get("user").id)).map((m) => m.teamId));
    return c.json({ teams: all.map((t) => ({ ...t, member: mine.has(t.id) })) });
  });

  app.get("/columns", async (c) => {
    const off = await guard(c);
    if (off) return off;
    const teamId = c.req.query("teamId");
    if (teamId !== undefined && !z.uuid().safeParse(teamId).success)
      return c.json({ code: "invalid_request", message: "teamId must be a Workspace id." }, 400);
    try {
      return c.json({
        catalog: await catalogTiles(db),
        team: teamId ? await teamTiles(db, teamId) : null,
        mine: await mineTiles(db, c.get("user").id),
      });
    } catch (err) {
      return failure(c, err);
    }
  });

  async function batch(c: Ctx) {
    const parsed = batchSchema.safeParse(await readJson(c, null));
    if (!parsed.success)
      return {
        error: c.json(
          {
            code: "invalid_request",
            message:
              "Send teamId (when a change touches the Workspace) and 1-50 changes: id, op (add, move or remove), ref (kind and skillId), to (catalog, team or mine; not for remove), and optionally access, acknowledged and manifest.",
          },
          400,
        ),
      } as const;
    return { value: parsed.data } as const;
  }

  app.post("/preview", async (c) => {
    const off = await guard(c);
    if (off) return off;
    const k = kit();
    if (!k)
      return c.json(
        { code: "skills_unavailable", message: "Skill storage is not configured." },
        503,
      );
    const body = await batch(c);
    if ("error" in body) return body.error;
    try {
      return c.json({
        changes: await previewBatch(k, actor(c), body.value.teamId, body.value.changes),
      });
    } catch (err) {
      return failure(c, err);
    }
  });

  app.post("/apply", async (c) => {
    const off = await guard(c);
    if (off) return off;
    const k = kit();
    if (!k)
      return c.json(
        { code: "skills_unavailable", message: "Skill storage is not configured." },
        503,
      );
    const body = await batch(c);
    if ("error" in body) return body.error;
    return c.json({ results: await applyBatch(k, actor(c), body.value) });
  });

  return app;
}
