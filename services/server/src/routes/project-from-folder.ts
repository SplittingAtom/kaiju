import type { Context } from "hono";
import { Hono } from "hono";
import { withTeam } from "@kaiju/db";
import {
  copyProjectRequestSchema,
  folderPreviewQuerySchema,
  projectFilesMax,
  promoteFolderRequestSchema,
  WORKSPACE_SYNC_WAIT_MS,
} from "@kaiju/protocol";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { logger } from "../logger.js";
import { decide, loadAccess } from "../projects/access.js";
import { copyToFolder } from "../projects/copy-to-folder.js";
import type { NewFromFiles } from "../projects/new-from-files.js";
import { previewFolder, promoteFolder } from "../projects/promote.js";
import { toProject } from "../projects/repository.js";
import { PROJECT_WRITE_BLOCK_CODES } from "../projects/repo-state.js";
import { DEFAULT_TEAM_MAX_OBJECTS, DEFAULT_UPLOAD_SETTINGS } from "../uploads/settings.js";
import type { WorkspaceSync } from "../workspace-sync/service.js";
import { OPERATION_LIMITS, admitOperation, rateLimited } from "../operation-limits.js";
import { invalidRequest, param, parseBody } from "../http/request.js";
import { admitPreview, FILES_CHANGED, NOT_TOLD } from "./share-preview.js";
import { memberOnly } from "./attached-folders.js";
import { idParam, isSlugConflict } from "./projects/shared.js";

/** As the contract, but tells a page from before KOBE-1206 what to do. */
const toldOrNot = promoteFolderRequestSchema.partial({ files_sha256: true });

type Ctx = Context<{ Variables: TeamVariables }>;

const fail = (c: Ctx, status: number, code: string, message: string, extra: object = {}) =>
  c.json({ code, message, ...extra }, status as 400);

const FORBIDDEN = {
  project: "Only team admins and contributors create projects.",
  "shared folder": "Only Workspace admins and contributors create shared folders.",
} as const;

/**
 * The refusals as the REST contract answers them (PF4: said clearly). `thing`: what was to be made;
 * `copied`: from a project, not from My files.
 */
function refusal(
  c: Ctx,
  r: Extract<NewFromFiles, { status: "refused" }>,
  thing: keyof typeof FORBIDDEN,
  copied = false,
): Response {
  const named = r.path === undefined ? "" : ` (${r.path})`;
  const source = copied ? "project" : "folder";
  const invalid = (message: string) => fail(c, 422, "invalid_input", message);
  switch (r.error) {
    case "not_found":
      return fail(
        c,
        404,
        "not_found",
        copied ? "No project with that id is available to you." : "No such folder in My files.",
      );
    case "forbidden":
      return fail(c, 403, "forbidden", FORBIDDEN[thing]);
    case "repo":
      return fail(
        c,
        409,
        PROJECT_WRITE_BLOCK_CODES.repo,
        "A Repo can't be copied to a shared folder: its files live on its Git host.",
      );
    case "shared_folder":
      return invalid("This is a shared folder already; only a project can be copied to one.");
    case "outside_my_files":
      return invalid(
        `Only a folder in My files can become a ${thing} (not uploads or a project's folder).`,
      );
    case "not_a_folder":
      return invalid("That is a file, not a folder.");
    case "empty_folder":
      return invalid(
        copied
          ? "This project has no files to copy; create the shared folder under Shared Folders instead."
          : thing === "project"
            ? "This folder is empty; create the project from Projects instead."
            : "This folder is empty; create the shared folder under Shared Folders instead.",
      );
    case "too_many_files":
      return invalid(
        `A ${thing} holds at most ${projectFilesMax(thing === "project" ? "project" : "folder")} files; this ${source} has more.`,
      );
    case "file_too_large":
      return fail(
        c,
        413,
        "file_too_large",
        `A file is larger than a ${thing === "project" ? "project" : "shared folder's"} file may be${named}.`,
      );
    case "invalid_path":
      return invalid(`A file name can't be used in a ${thing}${named}.`);
    case "conflict_file":
      return invalid(`Resolve the conflict copy first: keep what you need and delete it${named}.`);
    case "quota_exceeded":
      return fail(
        c,
        507,
        "quota_exceeded",
        r.limit !== "objects"
          ? `The ${thing} would pass your workspace's storage quota.`
          : copied
            ? `The ${thing} would pass your workspace's object budget.`
            : `The ${thing} would pass your workspace's object budget: the files in My files count until they are cleaned up, so a move needs room for both.`,
        { limit: r.limit ?? "bytes" },
      );
    case "legal_hold":
      return fail(
        c,
        409,
        "legal_hold",
        `This workspace is under a legal hold; its files can't move into a ${thing}.`,
      );
    case "files_changed":
      return fail(c, 409, "files_changed", FILES_CHANGED);
    case "slug_taken":
      return fail(c, 409, "slug_taken", `Too many ${thing}s use a name like that; pick another.`);
    case "changed":
      c.header("Retry-After", "2");
      return fail(c, 503, "busy", `The ${source} changed while the ${thing} was made. Try again.`);
    case "storage_failed":
      return fail(c, 503, "storage_unavailable", "File storage is not available. Try again.");
  }
}

/**
 * `POST /v1/projects/from-folder` (KOBE-586, projects-in-conversations PF1-PF6; contract
 * `promoteFolderRequestSchema`): a folder of the caller's own My files becomes a project they
 * own, in one commit, then leaves My files and mounts for them (`projects/promote.ts`); with
 * `kind: "folder"` a shared folder (KOBE-1205, SF5).
 * `POST /v1/projects/:id/copy-to-folder` (KOBE-1205, SF6; `copyProjectRequestSchema`): a new shared
 * folder with the project's files, the project unchanged (`projects/copy-to-folder.ts`).
 * `GET /v1/projects/from-folder/preview`: how many files would move and which are hidden.
 * Team admins and contributors only (`team.projects.create`, PR4); members get 403. What makes
 * files readable for the Workspace is a member's own decision: an agent is refused (SE4).
 */
export function projectFromFolderRoutes(
  deps: ServerDeps,
  sync?: WorkspaceSync,
): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  app.use(requireTeam(deps));
  app.use(requireTeamPermission("team.read"));
  const settings = () => deps.uploads ?? DEFAULT_UPLOAD_SETTINGS;
  const shared = () => ({
    db,
    blobs: deps.blobs,
    limits: {
      quotaDefaultBytes: settings().defaultQuotaBytes,
      maxObjectsDefault: settings().defaultMaxObjects ?? DEFAULT_TEAM_MAX_OBJECTS,
      maxFileBytes: settings().maxFileBytes,
    },
    log: logger,
  });
  const mayCreate = (c: Ctx) => decide(c.get("team").role, undefined).can.create;

  const respond = async (
    c: Ctx,
    thing: keyof typeof FORBIDDEN,
    copied: boolean,
    make: (owner: { teamId: string; userId: string }) => Promise<NewFromFiles>,
  ): Promise<Response> => {
    const owner = { teamId: c.get("team").id, userId: c.get("user").id };
    let result: NewFromFiles;
    try {
      result = await make(owner);
    } catch (err) {
      if (isSlugConflict(err)) {
        return fail(c, 409, "slug_taken", `Another ${thing} took that name just now. Try again.`);
      }
      throw err;
    }
    if (result.status === "refused") return refusal(c, result, thing, copied);
    const id = result.project.id;
    const project = await withTeam(db, owner.teamId, async (tx) => {
      const access = await loadAccess(tx, owner, id);
      return access ? toProject(tx, owner.teamId, access.project, access.role) : undefined;
    });
    if (!project) return fail(c, 404, "not_found", "No project with that id is available to you.");
    return c.json(project, 201);
  };

  const settle = (owner: { teamId: string; userId: string }) =>
    deps.sandboxWire.syncWorkspace(owner, WORKSPACE_SYNC_WAIT_MS);
  // Both make private files readable for the whole Workspace, a project's as much as a folder's.
  const noAgent = (c: Ctx) => memberOnly(c, "Only a member can make files of My files shared.");

  app.get("/from-folder/preview", async (c) => {
    const agent = noAgent(c);
    if (agent) return agent;
    const query = folderPreviewQuerySchema.safeParse(c.req.query());
    if (!query.success) return invalidRequest(c, "Give the folder's path.");
    const folder = query.data.kind === "folder";
    const thing = folder ? "shared folder" : "project";
    if (!mayCreate(c)) return fail(c, 403, "forbidden", FORBIDDEN[thing]);
    const owner = { teamId: c.get("team").id, userId: c.get("user").id };
    const limited = await admitPreview(c, db);
    if (limited) return limited;
    // As the share itself does, so that the newest files are counted and named.
    if (folder) await settle(owner);
    const preview = await previewFolder(db, owner, query.data);
    return "status" in preview ? refusal(c, preview, thing) : c.json(preview, 200);
  });

  app.post("/from-folder", async (c) => {
    const agent = noAgent(c);
    if (agent) return agent;
    const body = await parseBody(c, toldOrNot);
    if (body && body.files_sha256 === undefined) return invalidRequest(c, NOT_TOLD);
    if (!body)
      return invalidRequest(
        c,
        "Give the folder's path and a name (1-100, without control or direction characters).",
      );
    const folder = body.kind === "folder";
    const thing = folder ? "shared folder" : "project";
    if (!mayCreate(c)) return fail(c, 403, "forbidden", FORBIDDEN[thing]);
    return respond(c, thing, false, (owner) =>
      promoteFolder(
        {
          ...shared(),
          sync,
          mounts: deps.projectMounts,
          ...(folder ? { settle: () => settle(owner) } : {}),
        },
        owner,
        { ...body, files_sha256: body.files_sha256 ?? "" },
      ),
    );
  });

  app.post("/:id/copy-to-folder", async (c) => {
    const agent = memberOnly(c, "Only a member can copy a project to a shared folder.");
    if (agent) return agent;
    const id = param(c, "id", idParam);
    if (!id.success) {
      return fail(c, 404, "not_found", "No project with that id is available to you.");
    }
    const body = await parseBody(c, copyProjectRequestSchema);
    if (!body)
      return invalidRequest(
        c,
        "Give the shared folder a name (1-100, without control or direction characters).",
      );
    if (!mayCreate(c)) return fail(c, 403, "forbidden", FORBIDDEN["shared folder"]);
    const limit = OPERATION_LIMITS.projectCopy;
    const verdict = await admitOperation(db, limit, c.get("user").id);
    if (!verdict.allowed) return rateLimited(c, limit, verdict);
    return respond(c, "shared folder", true, (owner) =>
      copyToFolder(shared(), owner, id.data, body),
    );
  });

  return app;
}
