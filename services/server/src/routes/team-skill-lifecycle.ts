import { Hono, type Context } from "hono";
import { z } from "zod";
import { SKILL_NAME_PATTERN } from "@kaiju/protocol";
import { requireTeam, type TeamVariables } from "../authz/middleware.js";
import { teamRoleAllows } from "../authz/permissions.js";
import type { ServerDeps } from "../deps.js";
import { invalidRequest, param, parseBody } from "../http/request.js";
import { findSkill } from "../skills/store.js";
import {
  archiveTeamSkill,
  lifecycleView,
  renameTeamSkill,
  replaceWithCatalog,
  unarchiveTeamSkill,
  type LifecycleCode,
} from "../skills/team-skill-lifecycle.js";
import { skillJson } from "./skill-json.js";

type Ctx = Context<{ Variables: TeamVariables }>;

const idSchema = z.uuid();
export const renameSchema = z.strictObject({ name: z.string().regex(SKILL_NAME_PATTERN) });

const REFUSALS: Readonly<Record<LifecycleCode, readonly [404 | 409, string]>> = {
  not_found: [404, "No such team skill here, or it is already in that state."],
  name_clash: [
    409,
    "The Workspace installed a Catalog skill with that name: remove it from the Workspace first, or rename this skill.",
  ],
  name_taken: [409, "Another of this Workspace's skills has that name (an archived one counts)."],
  reserved_name: [409, "That name is reserved for Kaiju's own skills."],
  no_catalog_copy: [409, "No approved Catalog version of this skill can be installed now."],
  no_version: [409, "The Catalog skill has no installable version right now."],
  not_installable: [409, "The Catalog version can't be installed right now."],
  blocked: [409, "The Workspace blocked the Catalog skill: unblock it first."],
  forbidden: [409, "The Catalog skill can't be installed here."],
};

/**
 * A team skill's lifecycle (KOBE-996), beside `skills.ts` under `/v1/skills`, Workspace admins
 * only: `POST /:id/archive`, `POST /:id/unarchive`, `PUT /:id/name`, `GET /:id/catalog-copy` (the
 * Catalog skill an approved promotion of it became) and `POST /:id/replace-with-catalog`. Audited.
 */
export function teamSkillLifecycleRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  app.use(requireTeam(deps));

  const refuse = (c: Ctx, code: LifecycleCode) => {
    const [status, message] = REFUSALS[code];
    return c.json({ code, message }, status);
  };

  /** The caller acts as a Workspace admin on a team skill of the active team: its id, or null. */
  function target(c: Ctx): string | Response {
    if (!teamRoleAllows(c.get("team").role, "team.skills.review"))
      return c.json({ code: "forbidden", message: "Only Workspace admins can do this." }, 403);
    const id = param(c, "id", idSchema);
    return id.success ? id.data : refuse(c, "not_found");
  }

  const who = (c: Ctx, skillId: string) => ({
    teamId: c.get("team").id,
    skillId,
    userId: c.get("user").id,
  });

  const skillOf = async (c: Ctx, skillId: string) => {
    const skill = await findSkill(db, { scope: "team", teamId: c.get("team").id }, skillId);
    return skill ? skillJson(skill) : null;
  };

  app.get("/:id/catalog-copy", async (c) => {
    const id = target(c);
    if (typeof id !== "string") return id;
    const view = await lifecycleView(db, c.get("team").id, id);
    return view ? c.json(view) : refuse(c, "not_found");
  });

  app.post("/:id/archive", async (c) => {
    const id = target(c);
    if (typeof id !== "string") return id;
    const r = await archiveTeamSkill(db, who(c, id));
    if (!r.ok) return refuse(c, r.code);
    return c.json({ skill: await skillOf(c, id), defaultSkillInstalled: r.defaultSkillInstalled });
  });

  app.post("/:id/unarchive", async (c) => {
    const id = target(c);
    if (typeof id !== "string") return id;
    const r = await unarchiveTeamSkill(db, who(c, id));
    if (!r.ok) return refuse(c, r.code);
    return c.json({ skill: await skillOf(c, id) });
  });

  app.put("/:id/name", async (c) => {
    const id = target(c);
    if (typeof id !== "string") return id;
    const body = await parseBody(c, renameSchema);
    if (!body)
      return invalidRequest(c, "Send a skill name: lowercase letters, digits and hyphens.");
    const r = await renameTeamSkill(db, { ...who(c, id), name: body.name });
    if (!r.ok) return refuse(c, r.code);
    return c.json({ skill: await skillOf(c, id), defaultSkillInstalled: r.defaultSkillInstalled });
  });

  app.post("/:id/replace-with-catalog", async (c) => {
    const id = target(c);
    if (typeof id !== "string") return id;
    const r = await replaceWithCatalog(db, who(c, id));
    if (!r.ok) return refuse(c, r.code);
    return c.json({
      skill: await skillOf(c, id),
      install: {
        skillId: r.copy.skillId,
        name: r.copy.name,
        semver: r.copy.semver,
        pinMode: "latest",
        access: r.access,
      },
    });
  });

  return app;
}
