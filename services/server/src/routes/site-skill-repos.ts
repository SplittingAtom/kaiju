import { skillRepoUpdateSchema } from "@kaiju/protocol";
import { Hono } from "hono";
import { z } from "zod";
import type { AuthVariables } from "../auth/session.js";
import { requireSitePermission } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { invalidRequest, notFound, param, parseBody } from "../http/request.js";
import { listSkillRepos, requestRepoCheck, updateSkillRepo } from "../skills/repos/store.js";

/** What the routes need of the check job. */
export interface SkillRepoCheckHandle {
  kick(): void;
}

/**
 * Skills Repos (`/v1/site/skill-repos`, KOBE-1188): the repositories this Site gets skills from,
 * what the last check found in each, their settings and Check now. Site Owner and Admins. A token
 * goes in and never comes out.
 */
export function siteSkillRepoRoutes(
  deps: ServerDeps,
  checker: SkillRepoCheckHandle | undefined,
): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const db = deps.database.db;
  app.use("*", requireSitePermission("site.skills.catalog.manage"));
  const list = () => listSkillRepos(db, checker !== undefined);
  const repoOf = async (id: string) => (await list()).repos.find((r) => r.id === id);

  app.get("/", async (c) => c.json(await list()));

  app.patch("/:id", async (c) => {
    const id = param(c, "id", z.uuid());
    const body = await parseBody(c, skillRepoUpdateSchema);
    if (!id.success) return notFound(c, "not_found", "No such Skills Repo.");
    if (!body)
      return invalidRequest(
        c,
        "Send at least one setting: an https address without credentials, a branch, a folder, a token or the switch.",
      );
    const r = await updateSkillRepo(db, deps.envelope, id.data, body, c.get("user").id);
    if (!r.ok && r.code === "no_envelope")
      return c.json(
        {
          code: "no_envelope_key",
          message: "This install has no envelope key, so it can't store a token.",
        },
        409,
      );
    const repo = r.ok ? await repoOf(id.data) : undefined;
    if (!repo) return notFound(c, "not_found", "No such Skills Repo.");
    checker?.kick();
    return c.json({ repo });
  });

  app.post("/:id/check", async (c) => {
    const id = param(c, "id", z.uuid());
    if (!id.success) return notFound(c, "not_found", "No such Skills Repo.");
    if (!checker)
      return c.json(
        {
          code: "unavailable",
          message: "This server can't check: it needs object storage and the egress proxy.",
        },
        409,
      );
    const r = await requestRepoCheck(db, id.data);
    if (r === "not_found") return notFound(c, "not_found", "No such Skills Repo.");
    if (r === "off")
      return c.json({ code: "repo_off", message: "Turn this Skills Repo on first." }, 409);
    checker.kick();
    return c.json({ repo: await repoOf(id.data) }, 202);
  });

  return app;
}
