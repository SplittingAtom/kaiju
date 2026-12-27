import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { withTeam } from "@kaiju/db";
import {
  isMemberDropPath,
  isThreadFolderName,
  WORKSPACE_DROP_FOLDER,
  WORKSPACE_FOLDER_PLACEHOLDER,
  workspaceFolderCreateRequestSchema,
  workspacePathSchema,
  type WorkspaceFileError,
  type WorkspaceFolderCreateResponse,
} from "@kaiju/protocol";
import type { TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { readJson } from "../http/request.js";
import { OPERATION_LIMITS, admitOperation, rateLimited } from "../operation-limits.js";
import { createWorkspaceFolder } from "../workspace-files/folder.js";
import { isInternalPath, isReadOnlyPath, joinPath } from "../workspace-files/paths.js";
import { checkoutSlugs } from "../workspace-sync/checkouts.js";
import type { WorkspaceSync } from "../workspace-sync/service.js";

type Ctx = Context<{ Variables: TeamVariables }>;

/** A parent path and a name of at most 1024 and 255 bytes, JSON-escaped, with room to spare. */
const FOLDER_MAX_BODY = 16 * 1024;

const fail = (
  c: Ctx,
  status: 400 | 403 | 409 | 502 | 503 | 507,
  code: WorkspaceFileError["code"],
  message: string,
) => c.json({ code, message }, status);
const badPath = (c: Ctx) => fail(c, 400, "invalid_path", "That is not a valid folder name.");
const readOnly = (c: Ctx) =>
  fail(c, 403, "read_only", "Project files and thread uploads are read-only here.");

/**
 * `POST /v1/workspace/files/folder` (KOBE-1133; contract `workspaceFolderCreateRequestSchema`):
 * New folder in the Workspace Rail's My Files. The owner comes from the session, never the
 * request. The path rules are the browser upload's (`POST /v1/workspace/files`) for a file named
 * `name` in `path`: the joined path passes `workspacePathSchema`, is not agent-internal, and is not
 * read-only (a checked-out project's folder is writable; the member's drop folder takes files
 * only, so `uploads/<name>` is refused). Shares the upload limit; audited as
 * `workspace.folder_created` (createWorkspaceFolder).
 */
export function registerWorkspaceFolder(
  app: Hono<{ Variables: TeamVariables }>,
  deps: ServerDeps,
  sync: WorkspaceSync,
): void {
  const db = deps.database.db;
  app.post(
    "/files/folder",
    bodyLimit({
      maxSize: FOLDER_MAX_BODY,
      onError: (c) =>
        c.json({ code: "invalid_request", message: "That request is too large." }, 413),
    }),
    async (c) => {
      const body = workspaceFolderCreateRequestSchema.safeParse(await readJson(c, undefined));
      if (!body.success) return badPath(c);
      const parent = body.data.path ?? "";
      const target = joinPath(parent, body.data.name);
      if (!workspacePathSchema.safeParse(target).success || isInternalPath(target)) {
        return badPath(c);
      }
      if (parent === WORKSPACE_DROP_FOLDER && isThreadFolderName(body.data.name)) {
        return fail(c, 400, "invalid_path", "That name is kept for thread uploads.");
      }
      const owner = { teamId: c.get("team").id, userId: c.get("user").id };
      const checkouts = await withTeam(db, owner.teamId, (tx) => checkoutSlugs(tx, owner));
      // The folder and its placeholder must both be writable: a drop (`uploads/<name>`) is a file
      // only, and a project's own folder (`projects/<slug>`) is never created here.
      const placeholder = joinPath(target, WORKSPACE_FOLDER_PLACEHOLDER);
      if (
        isMemberDropPath(target) ||
        isReadOnlyPath(target, checkouts) ||
        isReadOnlyPath(placeholder, checkouts)
      ) {
        return readOnly(c);
      }
      const limit = OPERATION_LIMITS.upload;
      const verdict = await admitOperation(db, limit, owner.userId);
      if (!verdict.allowed) return rateLimited(c, limit, verdict);
      const result = await createWorkspaceFolder(db, sync, owner, target);
      if (!result.ok) {
        return result.limit === undefined
          ? fail(c, result.status as 403 | 409 | 502 | 503 | 507, result.code, result.message)
          : c.json({ code: result.code, message: result.message, limit: result.limit }, 507);
      }
      const res: WorkspaceFolderCreateResponse = { path: result.path };
      return c.json(res, 201);
    },
  );
}
