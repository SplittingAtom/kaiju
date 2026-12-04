import { createHash } from "node:crypto";
import type { Context, Hono } from "hono";
import { withTeam, type KaijuDb } from "@kaiju/db";
import {
  FILE_VERSION_MAX_BYTES,
  UPLOAD_DEFAULT_MAX_FILE_BYTES,
  fileVersionFrameQuerySchema,
  fileVersionRestoreBodySchema,
  fileVersionsQuerySchema,
  type FileVersionsResponse,
  type WorkspaceSaveConflict,
} from "@kaiju/protocol";
import { recordAudit } from "../audit/record.js";
import type { TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { mayLoadFrame, workspaceFrameDocument } from "../artifacts/frame-document.js";
import { FRAME_HEADERS } from "../artifacts/serve.js";
import { invalidRequest, param, readJson } from "../http/request.js";
import { readCappedStream } from "../http/read-capped.js";
import { logger } from "../logger.js";
import { uuidSchema } from "../threads/schemas.js";
import { DEFAULT_UPLOAD_SETTINGS } from "../uploads/settings.js";
import { fileEntry } from "../workspace-files/browse.js";
import { attachmentDisposition, isInternalPath, isReadOnlyPath } from "../workspace-files/paths.js";
import { saveWorkspaceFile } from "../workspace-files/save.js";
import {
  findFileVersion,
  listFileVersions,
  type StoredVersion,
} from "../workspace-files/versions.js";
import { checkoutSlugs } from "../workspace-sync/checkouts.js";
import type { WorkspaceOwner } from "../workspace-sync/keys.js";
import type { WorkspaceSync } from "../workspace-sync/service.js";
import { WORKSPACE_FRAME_MAX_BYTES } from "./workspace-frame.js";

type Ctx = Context<{ Variables: TeamVariables }>;

/** Only versions of these files are framed, as `GET /v1/workspace/frame`. */
const HTML_FILE = /\.html?$/i;

const notFound = (c: Ctx) => c.json({ code: "not_found", message: "No such version." }, 404);
const tooLarge = (c: Ctx) =>
  c.json({ code: "file_too_large", message: "This version is too large to show." }, 413);
const unavailable = (c: Ctx) =>
  c.json({ code: "content_unavailable", message: "This version's content is unavailable." }, 503);

const ownerOf = (c: Ctx): WorkspaceOwner => ({
  teamId: c.get("team").id,
  userId: c.get("user").id,
});

/**
 * Whether the caller may see versions of `path` now: never agent-internal paths, and under
 * `projects/` only inside the caller's own checkout (project access rules, KOBE-579): the same
 * paths the save writes to, so versions of a checkout given up are not shown.
 */
function visible(path: string, checkouts: ReadonlySet<string>): boolean {
  return !isInternalPath(path) && !isReadOnlyPath(path, checkouts);
}

/** The caller's own version `id` while its path is visible to them (else undefined). */
async function ownVersion(
  db: KaijuDb,
  owner: WorkspaceOwner,
  id: string,
  audit: boolean,
): Promise<StoredVersion | undefined> {
  return withTeam(db, owner.teamId, async (tx) => {
    const version = await findFileVersion(tx, owner, id);
    if (!version || !visible(version.path, await checkoutSlugs(tx, owner))) return undefined;
    if (audit) {
      await recordAudit(tx, {
        action: "workspace.file_downloaded",
        teamId: owner.teamId,
        target: { userId: owner.userId, bytes: version.size },
      });
    }
    return version;
  });
}

/** A version's bytes, at most `max`, checked against its SHA-256 (content-addressed). */
async function readVersion(
  sync: WorkspaceSync,
  version: StoredVersion,
  max: number,
): Promise<Buffer | "too_large" | "unavailable"> {
  if (version.size > max) return "too_large";
  const object = await sync.objects.get(version.blobKey);
  if (!object) return "unavailable";
  if (object.size > max) {
    object.body.destroy();
    return "too_large";
  }
  const bytes = await readCappedStream(object.body, max);
  if (bytes === undefined) return "too_large";
  return createHash("sha256").update(bytes).digest("hex") === version.sha256
    ? bytes
    : "unavailable";
}

/**
 * Versions of the caller's workspace files (KOBE-877, html-iteration HI4/HI6, contract
 * `@kaiju/protocol` file-versions.ts). Mounted with the workspace file routes (`team.chat`; the
 * owner always from the session): every read and write names the caller's own (team, user), so a
 * member only ever sees their own versions, and under `projects/` only inside their checkout.
 * - `GET /file-versions?path=`: the file's versions, newest first;
 * - `GET /file-versions/:id`: one version's content as an attachment (audited as a download);
 * - `POST /file-versions/:id/restore`: the version's content written as the file's new content
 *   through the save (base check, quotas, lock, audit), recording a `restore` version; the other
 *   versions are never changed;
 * - `GET /version-frame?version=&team=`: an HTML version as the history's iframe document, with
 *   exactly `GET /v1/workspace/frame`'s headers, checks, 1 MB cap and audit.
 */
export function registerWorkspaceFileVersions(
  app: Hono<{ Variables: TeamVariables }>,
  deps: ServerDeps,
  sync: WorkspaceSync,
): void {
  const db = deps.database.db;

  app.get("/file-versions", async (c) => {
    const query = fileVersionsQuerySchema.safeParse(
      Object.fromEntries(new URL(c.req.url).searchParams),
    );
    if (!query.success) return invalidRequest(c, "Name the file.");
    const { path } = query.data;
    const owner = ownerOf(c);
    const versions = await withTeam(db, owner.teamId, async (tx) =>
      visible(path, await checkoutSlugs(tx, owner)) ? listFileVersions(tx, owner, path) : undefined,
    );
    if (versions === undefined) {
      return c.json({ code: "not_found", message: "No such file or folder." }, 404);
    }
    const body: FileVersionsResponse = { path, versions };
    c.header("cache-control", "private, no-store");
    return c.json(body);
  });

  app.get("/file-versions/:id", async (c) => {
    const id = param(c, "id", uuidSchema);
    if (!id.success) return invalidRequest(c);
    const owner = ownerOf(c);
    const version = await ownVersion(db, owner, id.data, true);
    if (!version) return notFound(c);
    try {
      const bytes = await readVersion(sync, version, FILE_VERSION_MAX_BYTES);
      if (bytes === "too_large") return tooLarge(c);
      if (bytes === "unavailable") return unavailable(c);
      return new Response(new Uint8Array(bytes), {
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(bytes.length),
          "content-disposition": attachmentDisposition(version.path),
          "x-content-type-options": "nosniff",
          "cache-control": "private, no-store",
        },
      });
    } catch (err) {
      logger.error({ err, teamId: owner.teamId }, "file version unreadable");
      return unavailable(c);
    }
  });

  app.post("/file-versions/:id/restore", async (c) => {
    const id = param(c, "id", uuidSchema);
    if (!id.success) return invalidRequest(c);
    const body = fileVersionRestoreBodySchema.safeParse(await readJson(c, null));
    if (!body.success) return invalidRequest(c, "Send the version of the file you have open.");
    const owner = ownerOf(c);
    const version = await ownVersion(db, owner, id.data, false);
    if (!version) return notFound(c);
    const maxBytes = Math.min(sync.limits.maxFileBytes, UPLOAD_DEFAULT_MAX_FILE_BYTES);
    const result = await (async () => {
      const bytes = await readVersion(sync, version, FILE_VERSION_MAX_BYTES);
      if (typeof bytes === "string") return bytes;
      return saveWorkspaceFile(db, sync, owner, {
        path: version.path,
        baseSha256: body.data.base_sha256,
        content: bytes,
        limitBytes: maxBytes,
        teamQuotaDefaultBytes: (deps.uploads ?? DEFAULT_UPLOAD_SETTINGS).defaultQuotaBytes,
        version: { origin: "restore" },
      });
    })().catch((err: unknown) => {
      logger.error({ err, teamId: owner.teamId }, "file version restore failed");
      return "unavailable" as const;
    });
    if (result === "too_large") return tooLarge(c);
    if (result === "unavailable") return unavailable(c);
    if (result.ok) return c.json(fileEntry(result.entry), 200);
    if ("current" in result) {
      const conflict: WorkspaceSaveConflict = {
        code: result.code,
        message: result.message,
        current: result.current,
      };
      return c.json(conflict, 409);
    }
    if ("limit" in result && result.limit !== undefined) {
      return c.json({ code: result.code, message: result.message, limit: result.limit }, 507);
    }
    return c.json({ code: result.code, message: result.message }, result.status);
  });

  app.get("/version-frame", async (c) => {
    if (!mayLoadFrame(c.req.raw.headers, deps.publicUrl)) {
      return c.json({ code: "forbidden_origin", message: "Cross-origin request rejected." }, 403);
    }
    const query = fileVersionFrameQuerySchema.safeParse(
      Object.fromEntries(new URL(c.req.url).searchParams),
    );
    if (!query.success) {
      return c.json(
        { code: "invalid_request", message: "That is not a valid frame request." },
        400,
      );
    }
    const owner = ownerOf(c);
    if (query.data.team !== owner.teamId) {
      return c.json(
        {
          code: "team_mismatch",
          message: "Your active team changed in another tab. Reload to continue.",
          activeTeamId: owner.teamId,
        },
        409,
      );
    }
    const found = await withTeam(db, owner.teamId, async (tx) => {
      const version = await findFileVersion(tx, owner, query.data.version);
      if (!version || !visible(version.path, await checkoutSlugs(tx, owner))) return "not_found";
      if (!HTML_FILE.test(version.path)) return "not_frameable";
      if (version.size > WORKSPACE_FRAME_MAX_BYTES) return "too_large";
      await recordAudit(tx, {
        action: "workspace.file_downloaded",
        teamId: owner.teamId,
        target: { userId: owner.userId, bytes: version.size },
      });
      return version;
    });
    if (found === "not_found") return notFound(c);
    if (found === "not_frameable") {
      return c.json({ code: "not_frameable", message: "Only HTML files open in a frame." }, 400);
    }
    if (found === "too_large") return tooLarge(c);
    try {
      const bytes = await readVersion(sync, found, WORKSPACE_FRAME_MAX_BYTES);
      if (bytes === "too_large") return tooLarge(c);
      if (bytes === "unavailable") return unavailable(c);
      return new Response(workspaceFrameDocument(bytes), { headers: FRAME_HEADERS });
    } catch (err) {
      logger.error({ err, teamId: owner.teamId }, "file version frame unreadable");
      return unavailable(c);
    }
  });
}
