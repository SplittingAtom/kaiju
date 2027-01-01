import {
  activateTopicRepoSchema,
  addTopicRepoSchema,
  confirmPublicRepoSchema,
  reviewRepoSkillSchema,
  skillRepoUpdateSchema,
  updateFromRepoSchema,
} from "@kaiju/protocol";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AuthVariables } from "../auth/session.js";
import { requireSitePermission } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { invalidRequest, notFound, param, parseBody } from "../http/request.js";
import { logger } from "../logger.js";
import { repoSkillDiff, repoSkillFile, updateFromRepo } from "../skills/repos/update.js";
import {
  activateTopicRepo,
  addTopicRepo,
  removeTopicRepo,
  topicRepoChanges,
} from "../skills/repos/topic.js";
import { confirmPublicRepo } from "../skills/repos/push-store.js";
import { approveRepoSkill, rejectRepoSkill, type ReviewRefusal } from "../skills/repos/approve.js";
import { listSkillRepos, requestRepoCheck, updateSkillRepo } from "../skills/repos/store.js";

const NO_STORE = {
  code: "unavailable",
  message: "This server has no object storage, so it can't read skill packages.",
};

const IS_BACKUP = {
  code: "is_backup",
  message:
    "Kaiju already uses this repository for skills. A repository it backs skills up to can have no other use.",
};

const NO_ENVELOPE = {
  code: "no_envelope_key",
  message: "This Site has no envelope key, so it can't store a token.",
};

const REVIEW_SAYS: Readonly<Record<Exclude<ReviewRefusal, "not_found">, string>> = {
  forbidden: "Only a Site admin can do this.",
  not_active: "Confirm first that the repository decides the tag.",
  changed: "The repository changed since you looked. Look at the skill again.",
  name_taken: "Another skill in the Catalog has this name. It stays.",
  not_newer: "The Catalog already has this version or a higher one.",
  retired: "The skill is retired in the Catalog. Restore it there first.",
  blocked: "Kaiju's scanner blocks it.",
  blocklisted: "Its files are on this Site's blocklist.",
  scan_busy: "Skill scanning is busy. Try again shortly.",
  not_stored: "Its files are no longer in the store. Check the repository again.",
};

const notTopic = (c: Context, why: "not_found" | "not_topic") =>
  why === "not_found"
    ? notFound(c, "not_found", "No such Skills Repo.")
    : c.json(
        {
          code: "site_repo",
          message: "The Site Skills Repo belongs to no tag. It can be changed or turned off.",
        },
        409,
      );

const missing = (c: Context, why: "not_found" | "not_stored") =>
  why === "not_found"
    ? notFound(c, "not_found", "The repository no longer offers this.")
    : c.json({ code: "not_stored", message: "The files are not in the store. Check again." }, 409);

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

  // A topic tag's repository (KOBE-1191): read first, and only confirmed does it decide the tag.
  app.post("/", async (c) => {
    const body = await parseBody(c, addTopicRepoSchema);
    if (!body)
      return invalidRequest(c, "Name a topic tag and an https address without credentials.");
    const r = await addTopicRepo(db, deps.envelope, body, c.get("user").id);
    if (r.ok) {
      checker?.kick();
      return c.json({ repo: await repoOf(r.id) }, 201);
    }
    if (r.code === "no_tag") return notFound(c, "not_found", "No active topic tag with that id.");
    if (r.code === "is_backup") return c.json(IS_BACKUP, 409);
    return r.code === "has_repo"
      ? c.json({ code: "has_repo", message: "This tag already has a repository." }, 409)
      : c.json(NO_ENVELOPE, 409);
  });

  app.delete("/:id", async (c) => {
    const id = param(c, "id", z.uuid());
    const r = id.success ? await removeTopicRepo(db, id.data) : "not_found";
    return r === "removed" ? c.body(null, 204) : notTopic(c, r);
  });

  app.get("/:id/tag-changes", async (c) => {
    const id = param(c, "id", z.uuid());
    const r = id.success ? await topicRepoChanges(db, id.data) : "not_found";
    return typeof r === "string" ? notTopic(c, r) : c.json(r);
  });

  app.post("/:id/activate", async (c) => {
    const id = param(c, "id", z.uuid());
    const body = await parseBody(c, activateTopicRepoSchema);
    if (!id.success) return notTopic(c, "not_found");
    if (!body) return invalidRequest(c, "Send the commit and the skills that lose the tag.");
    const r = await activateTopicRepo(db, id.data, body);
    if (r === "active") {
      checker?.kick();
      return c.json({ repo: await repoOf(id.data) });
    }
    if (r === "not_found" || r === "not_topic") return notTopic(c, r);
    return c.json(
      r === "changed"
        ? {
            code: "changed",
            message:
              "The repository or the tag changed since you looked. Look again, then confirm.",
          }
        : { code: "not_read", message: "Kaiju has to read the repository first. Check it again." },
      409,
    );
  });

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
    if (!r.ok && r.code === "no_envelope") return c.json(NO_ENVELOPE, 409);
    if (!r.ok && r.code === "is_backup") return c.json(IS_BACKUP, 409);
    if (!r.ok && r.code === "not_topic") return notTopic(c, "not_topic");
    const repo = r.ok ? await repoOf(id.data) : undefined;
    if (!repo) return notFound(c, "not_found", "No such Skills Repo.");
    checker?.kick();
    return c.json({ repo });
  });

  // Anyone can read the repository, and the Site admin wants the tag's skills there (KOBE-1197).
  app.post("/:id/confirm-public", async (c) => {
    const id = param(c, "id", z.uuid());
    const body = await parseBody(c, confirmPublicRepoSchema);
    if (!id.success) return notFound(c, "not_found", "No such Skills Repo.");
    if (!body) return invalidRequest(c, "Send the repository's address.");
    if (!(await confirmPublicRepo(db, id.data, body.url)))
      return c.json(
        { code: "changed", message: "The repository changed since you looked. Look again." },
        409,
      );
    checker?.kick();
    return c.json({ repo: await repoOf(id.data) });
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

  // Update (KOBE-1189): the packages the admin was shown, by hash.
  app.post("/:id/update", async (c) => {
    const id = param(c, "id", z.uuid());
    const body = await parseBody(c, updateFromRepoSchema);
    if (!id.success) return notFound(c, "not_found", "No such Skills Repo.");
    if (!body) return invalidRequest(c, "Name the skills to update and the packages you saw.");
    if (!deps.blobs) return c.json(NO_STORE, 503);
    const r = await updateFromRepo({ db, blobs: deps.blobs, log: logger }, id.data, body.skills);
    if (r.ok) return c.json({ results: r.results, repo: await repoOf(id.data) });
    if (r.code === "not_found") return notFound(c, "not_found", "No such Skills Repo.");
    return c.json(
      r.code === "off"
        ? { code: "repo_off", message: "Turn this Skills Repo on first." }
        : {
            code: "needs_approval",
            message: "A topic repo's skills are approved one by one, not updated.",
          },
      409,
    );
  });

  // A topic repository's skill, approved or rejected as it was shown (KOBE-1192).
  for (const [verb, decide] of [
    ["approve", approveRepoSkill],
    ["reject", rejectRepoSkill],
  ] as const)
    app.post(`/:id/skills/:skill/${verb}`, async (c) => {
      const id = param(c, "id", z.uuid());
      const entry = param(c, "skill", z.uuid());
      const body = await parseBody(c, reviewRepoSkillSchema);
      if (!id.success || !entry.success) return notFound(c, "not_found", "No such skill.");
      if (!body) return invalidRequest(c, "Send the commit and the package you saw.");
      if (!deps.blobs) return c.json(NO_STORE, 503);
      const r = await decide(
        { db, blobs: deps.blobs, log: logger },
        id.data,
        entry.data,
        body,
        c.get("user").id,
      );
      if (r.ok) return c.json({ skillId: r.skillId, repo: await repoOf(id.data) });
      if (r.code === "not_found") return notFound(c, "not_found", "No such skill.");
      const status = r.code === "forbidden" ? 403 : r.code === "scan_busy" ? 429 : 409;
      return c.json({ code: r.code, message: REVIEW_SAYS[r.code] }, status);
    });

  // What Update would publish, set against the Catalog's version: the same answers as the
  // review console's diff and file.
  app.get("/:id/skills/:skill/diff", async (c) => {
    const id = param(c, "id", z.uuid());
    const entry = param(c, "skill", z.uuid());
    if (!deps.blobs) return c.json(NO_STORE, 503);
    if (!id.success || !entry.success) return notFound(c, "not_found", "No such skill.");
    const r = await repoSkillDiff(
      { db, blobs: deps.blobs },
      id.data,
      entry.data,
      c.req.query("path"),
    );
    return typeof r === "string" ? missing(c, r) : c.json(r);
  });
  app.get("/:id/skills/:skill/file", async (c) => {
    const id = param(c, "id", z.uuid());
    const entry = param(c, "skill", z.uuid());
    const path = c.req.query("path");
    if (!deps.blobs) return c.json(NO_STORE, 503);
    if (!id.success || !entry.success || !path) return notFound(c, "not_found", "No such file.");
    const r = await repoSkillFile({ db, blobs: deps.blobs }, id.data, entry.data, path);
    return typeof r === "string" ? missing(c, r) : c.json(r);
  });

  return app;
}
