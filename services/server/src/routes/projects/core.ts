import { Hono, type Context } from "hono";
import { withTeam, type KaijuTx } from "@kaiju/db";
import {
  createProjectRequestSchema,
  deleteProjectQuerySchema,
  listProjectsQuerySchema,
  updateProjectRequestSchema,
} from "@kaiju/protocol";
import { notifyTeamWorkspaces } from "../../event-stream/access.js";
import { type TeamVariables } from "../../authz/middleware.js";
import { delegationOf } from "../../kaiju-mcp/delegation.js";
import { decide, type ProjectAccess } from "../../projects/access.js";
import { folderUsedIn } from "../../projects/attached-folders.js";
import { folderChangeCounts } from "../../projects/folder-visits.js";
import {
  createProject,
  deleteProject,
  listOwnerless,
  listProjects,
  toProject,
  updateProject,
  type ProjectFailure,
} from "../../projects/repository.js";
import { confirmCheckouts } from "../../projects/unsynced-copies.js";
import { invalidRequest, parseBody } from "../../http/request.js";
import { ERRORS, failure, folderMemberOnly, isSlugConflict, type ProjectKit } from "./shared.js";

const PLAIN_TEXTS = "A name or description is one line without control or direction characters.";

/** Creating, listing, reading, changing and deleting projects (and the ownerless list, PR5). */
export function projectCoreRoutes(kit: ProjectKit): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const { deps, db, viewerOf, withProject } = kit;

  /** KOBE-1210: `folder_use_changed` says where the folder is used now, to ask again. */
  const refused = async (
    c: Context,
    tx: KaijuTx,
    { project }: ProjectAccess,
    error: ProjectFailure,
    detail?: string,
  ) => {
    if (error !== "folder_use_changed") return failure(c, error, detail);
    const [status, code, message] = ERRORS[error];
    return c.json({ code, message, used_in: await folderUsedIn(tx, project) }, status);
  };

  app.post("/", async (c) => {
    const body = await parseBody(c, createProjectRequestSchema);
    if (!body)
      return invalidRequest(
        c,
        `Check the project fields (name, slug, instructions up to 8 KiB). ${PLAIN_TEXTS}`,
      );
    if (!decide(c.get("team").role, undefined).can.create) return failure(c, "forbidden");
    const viewer = viewerOf(c);
    try {
      const res = await withTeam(db, viewer.teamId, async (tx) => {
        const created = await createProject(tx, viewer, body);
        if (!created.ok) return failure(c, created.error);
        const { row } = created.value;
        return c.json(await toProject(tx, viewer.teamId, row, "owner"), 201);
      });
      // PF5 (KOBE-586): a new project mounts for its creator at once (MT1 creator rule).
      if (res.status === 201) await deps.projectMounts.reconcileUser(viewer.teamId, viewer.userId);
      return res;
    } catch (err) {
      if (isSlugConflict(err)) return failure(c, "slug_taken");
      throw err;
    }
  });

  app.get("/", async (c) => {
    const query = listProjectsQuerySchema.safeParse(c.req.query());
    if (!query.success)
      return invalidRequest(
        c,
        "role may only be editor and kind only folder; include_archived true or false.",
      );
    const viewer = viewerOf(c);
    const foldersOnly = query.data.kind === "folder";
    const list = await withTeam(db, viewer.teamId, async (tx) => {
      const found = await listProjects(tx, viewer, {
        includeArchived: query.data.include_archived ?? false,
        teamRole: c.get("team").role,
        editorOnly: query.data.role === "editor",
        foldersOnly,
      });
      // KOBE-1207: the caller's own marks, for the member in person.
      if (!foldersOnly || delegationOf(c) !== undefined) return found;
      const counts = await folderChangeCounts(tx, viewer);
      return found.map((p) => {
        const changed_files = counts.get(p.id);
        return changed_files === undefined ? p : { ...p, changed_files };
      });
    });
    return c.json({ projects: list });
  });

  /** PR5: projects whose only owner left the workspace, for team admins ("No owner: assign one"). */
  app.get("/no-owner", async (c) => {
    if (!decide(c.get("team").role, undefined).can.manage_members) {
      return failure(c, "forbidden");
    }
    const query = listProjectsQuerySchema.safeParse(c.req.query());
    if (!query.success || query.data.role !== undefined) {
      return invalidRequest(
        c,
        "Only include_archived (true or false) and kind (folder) are accepted.",
      );
    }
    const teamId = viewerOf(c).teamId;
    const list = await withTeam(db, teamId, (tx) =>
      listOwnerless(tx, teamId, {
        includeArchived: query.data.include_archived ?? false,
        foldersOnly: query.data.kind === "folder",
      }),
    );
    return c.json({ projects: list });
  });

  app.get("/:id", (c) =>
    withProject(c, "view", async (tx, a) =>
      c.json(await toProject(tx, a.project.teamId, a.project, a.role)),
    ),
  );

  app.patch("/:id", async (c) => {
    const body = await parseBody(c, updateProjectRequestSchema);
    if (!body)
      return invalidRequest(
        c,
        `Check the project fields (instructions up to 8 KiB). ${PLAIN_TEXTS}`,
      );
    let confirmed: ReadonlySet<string> | undefined;
    if (body.save_mode === "direct") {
      // SV5: the holders' sandboxes push what they still hold. They are asked before the change's
      // transaction, which holds locks their pushes need, and only for who may switch.
      const switching = await withProject(c, "manage", (_tx, access) =>
        Promise.resolve(
          access.saveMode === "direct" || access.project.kind !== "project"
            ? undefined
            : access.project.id,
        ),
      );
      if (switching instanceof Response) return switching;
      if (switching !== undefined) {
        confirmed = await confirmCheckouts(
          db,
          (target, ms, id) => deps.sandboxWire.syncWorkspace(target, ms, id),
          viewerOf(c).teamId,
          switching,
        );
      }
    }
    return withProject(c, "manage", async (tx, access) => {
      const agent = folderMemberOnly(c, access);
      if (agent) return agent;
      const updated = await updateProject(
        tx,
        deps.projectMounts,
        viewerOf(c),
        access,
        body,
        confirmed,
      );
      if (!updated.ok && updated.people !== undefined) {
        // SV5: the switch to saving directly names whose changes it would lose.
        const [status, code, message] =
          ERRORS[updated.error === "unsynced_work" ? "unsynced_work" : "uncommitted_work"];
        return c.json(
          {
            code,
            message: updated.detail ?? message,
            ...(code === "uncommitted_work"
              ? { uncommitted_working_copies: updated.people.length }
              : {}),
            user_ids: updated.people.map((p) => p.id),
          },
          status,
        );
      }
      if (!updated.ok) return refused(c, tx, access, updated.error);
      // KOBE-1203: open pages read the project again, so nobody goes on in the old mode, or edits a
      // folder that is archived now (KOBE-1210). Sent when this transaction commits.
      if (body.save_mode !== undefined || access.project.kind === "folder")
        await notifyTeamWorkspaces(tx, access.project.teamId);
      return c.json(await toProject(tx, access.project.teamId, updated.value.row, access.role));
    });
  });

  app.delete("/:id", async (c) => {
    const query = deleteProjectQuerySchema.safeParse(c.req.query());
    if (!query.success) {
      return invalidRequest(
        c,
        "confirmed_uncommitted is a whole number of working copies, confirmed_use the revision of used-in.",
      );
    }
    let members: readonly string[] | undefined;
    const res = await withProject(c, "manage", async (tx, access) => {
      const agent = folderMemberOnly(c, access);
      if (agent) return agent;
      const deleted = await deleteProject(tx, viewerOf(c), access.project, {
        uncommitted: query.data.confirmed_uncommitted,
        use: query.data.confirmed_use,
      });
      if (deleted.ok) {
        // Open pages of everyone: the folder was on their lists and in their conversations.
        if (access.project.kind === "folder") {
          await notifyTeamWorkspaces(tx, access.project.teamId);
        }
        members = deleted.value;
        return c.body(null, 204);
      }
      if (deleted.error === "uncommitted_work") {
        // KOBE-780: more uncommitted work than the caller confirmed; the dialog asks again.
        const [status, code, message] = ERRORS.uncommitted_work;
        return c.json(
          { code, message, uncommitted_working_copies: Number(deleted.detail) },
          status,
        );
      }
      return refused(c, tx, access, deleted.error, deleted.detail);
    });
    if (members !== undefined) {
      const { teamId, userId } = viewerOf(c);
      await deps.projectMounts.membersChanged(teamId, members, userId);
    }
    return res;
  });

  return app;
}
