import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { Hono } from "hono";
import { z } from "zod";
import {
  restoreProjectFileRequestSchema,
  revertProjectRequestSchema,
  workspacePathSchema,
} from "@kaiju/protocol";
import { type TeamVariables } from "../../authz/middleware.js";
import { revertTo } from "../../projects/commits.js";
import { fileAt, headZip, servable } from "../../projects/history.js";
import type { TreeFile } from "../../projects/tree.js";
import { logger } from "../../logger.js";
import { uuidSchema } from "../../threads/schemas.js";
import { recordAudit } from "../../audit/record.js";
import { mayLoadFrame, workspaceFrameDocument } from "../../artifacts/frame-document.js";
import { FRAME_HEADERS } from "../../artifacts/serve.js";
import { readCappedStream } from "../../http/read-capped.js";
import { WORKSPACE_FRAME_MAX_BYTES } from "../workspace-frame.js";
import { attachmentDisposition, isInternalPath } from "../../workspace-files/paths.js";
import { invalidRequest, param, parseBody } from "../../http/request.js";
import {
  idParam,
  seqParam,
  fail,
  notFound,
  noStorage,
  commitAnswer,
  historyAnswer,
  type CommitKit,
} from "./shared.js";

/** Only these files open in a commit's frame, as `GET /v1/workspace/frame`. */
const HTML_FILE = /\.html?$/i;

/** Strict: unknown parameters are refused. The team is required (a frame can't send a header). */
export const commitFrameQuerySchema = z.strictObject({
  path: workspacePathSchema,
  team: uuidSchema,
});

const unavailable = (c: Parameters<typeof fail>[0]) =>
  fail(c, 503, "content_unavailable", "The file's content is unavailable.");

/** A commit's files and frame, reverting a commit, and the head as a zip (GV5). */
export function projectHistoryRoutes(kit: CommitKit): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const { deps, db, owner, withProject } = kit;

  app.get("/:id/commits/:seq/files/*", async (c) => {
    const seq = param(c, "seq", seqParam);
    const marker = `/commits/${c.req.param("seq") ?? ""}/files/`;
    const raw = c.req.path.slice(c.req.path.indexOf(marker) + marker.length);
    let decoded: string;
    try {
      decoded = raw.split("/").map(decodeURIComponent).join("/");
    } catch {
      return invalidRequest(c, "That is not a valid file path.");
    }
    const path = workspacePathSchema.safeParse(decoded);
    if (!seq.success || !path.success) return invalidRequest(c, "That is not a valid file path.");
    const blobs = deps.blobs;
    if (!blobs) return noStorage(c);
    let file: TreeFile | undefined;
    const found = await withProject(c, "view", async (tx, access) => {
      file = await fileAt(tx, access.project.teamId, access.project.id, seq.data, path.data);
      if (!file || !servable(blobs, access.project.teamId, access.project.id, file.blobRef)) {
        return fail(c, 404, "not_found", "No such file at that commit.");
      }
      return c.body(null, 200);
    });
    if (found.status !== 200 || file === undefined) return found;
    const object = await blobs.objects.get(file.blobRef);
    if (!object)
      return fail(c, 502, "content_missing", "The file's content is missing in storage.");
    return new Response(Readable.toWeb(object.body) as ReadableStream, {
      status: 200,
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(file.size),
        "content-disposition": attachmentDisposition(file.path),
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
      },
    });
  });

  /**
   * `GET /:id/commits/:seq/frame?path=&team=` (KOBE-878, html-iteration HI9): an HTML file as it
   * was at a commit, as the document of the commit Compare's iframe, served exactly like
   * `GET /v1/workspace/frame` (KOBE-268): iframe loads from Kaiju's own page only (checked first),
   * a strict query naming the active team (409 otherwise), `.html`/`.htm` only, at most
   * {@link WORKSPACE_FRAME_MAX_BYTES} before and after reading, the project's own key space only,
   * the SHA-256 of the bytes checked, `workspaceFrameDocument` (WebRTC guard first),
   * `FRAME_HEADERS` (opaque origin, no network) and audited `workspace.file_downloaded` like the
   * frame. Who: anyone who may view the project, as the file download beside it.
   */
  app.get("/:id/commits/:seq/frame", async (c) => {
    if (!mayLoadFrame(c.req.raw.headers, deps.publicUrl)) {
      return fail(c, 403, "forbidden_origin", "Cross-origin request rejected.");
    }
    const seq = param(c, "seq", seqParam);
    const query = commitFrameQuerySchema.safeParse(
      Object.fromEntries(new URL(c.req.url).searchParams),
    );
    if (!seq.success || !query.success) {
      return fail(c, 400, "invalid_request", "That is not a valid frame request.");
    }
    const { path, team } = query.data;
    const activeTeam = c.get("team").id;
    if (team !== activeTeam) {
      return c.json(
        {
          code: "team_mismatch",
          message: "Your active team changed in another tab. Reload to continue.",
          activeTeamId: activeTeam,
        },
        409,
      );
    }
    // As the other frames: an internal path is never served (defence in depth; project trees
    // normally hold none).
    if (isInternalPath(path)) return fail(c, 404, "not_found", "No such file at that commit.");
    if (!HTML_FILE.test(path)) {
      return fail(c, 400, "not_frameable", "Only HTML files open in a frame.");
    }
    const blobs = deps.blobs;
    if (!blobs) return noStorage(c);
    let file: TreeFile | undefined;
    const found = await withProject(c, "view", async (tx, access) => {
      file = await fileAt(tx, access.project.teamId, access.project.id, seq.data, path);
      if (!file || !servable(blobs, access.project.teamId, access.project.id, file.blobRef)) {
        return fail(c, 404, "not_found", "No such file at that commit.");
      }
      if (file.size > WORKSPACE_FRAME_MAX_BYTES) {
        return fail(c, 413, "file_too_large", "This file is too large to show.");
      }
      await recordAudit(tx, {
        action: "workspace.file_downloaded",
        teamId: access.project.teamId,
        target: { userId: c.get("user").id, bytes: file.size },
      });
      return c.body(null, 200);
    });
    if (found.status !== 200 || file === undefined) return found;
    const served = file;
    try {
      const object = await blobs.objects.get(served.blobRef);
      if (!object) return unavailable(c);
      if (object.size > WORKSPACE_FRAME_MAX_BYTES) {
        object.body.destroy();
        return fail(c, 413, "file_too_large", "This file is too large to show.");
      }
      const bytes = await readCappedStream(object.body, WORKSPACE_FRAME_MAX_BYTES);
      if (bytes === undefined)
        return fail(c, 413, "file_too_large", "This file is too large to show.");
      // Content-addressed: anything but the commit's version is never shown as it.
      if (createHash("sha256").update(bytes).digest("hex") !== served.sha256) return unavailable(c);
      return new Response(workspaceFrameDocument(bytes), { headers: FRAME_HEADERS });
    } catch (err) {
      logger.error({ err, teamId: activeTeam }, "project commit frame unreadable");
      return unavailable(c);
    }
  });

  app.post("/:id/commits/:seq/revert", async (c) => {
    const id = param(c, "id", idParam);
    const seq = param(c, "seq", seqParam);
    if (!id.success) return notFound(c);
    if (!seq.success) return commitAnswer(c, { status: "commit_not_found" });
    const body = await parseBody(c, revertProjectRequestSchema);
    if (!body)
      return invalidRequest(
        c,
        "Give head_seq, and optionally a message (1 to 500 characters, without control or direction characters).",
      );
    const result = await revertTo(
      { db, mounts: deps.projectMounts, log: logger },
      owner(c),
      id.data,
      seq.data,
      body.message,
      { headSeq: body.head_seq },
    );
    return historyAnswer(c, result);
  });

  /** SF9 (KOBE-1201): one file back to its version at `seq`, where changes are saved directly. */
  app.post("/:id/commits/:seq/restore", async (c) => {
    const id = param(c, "id", idParam);
    const seq = param(c, "seq", seqParam);
    if (!id.success) return notFound(c);
    if (!seq.success) return commitAnswer(c, { status: "commit_not_found" });
    const body = await parseBody(c, restoreProjectFileRequestSchema);
    if (!body) {
      return invalidRequest(
        c,
        "Give the file's path and base_sha256 (null when there is no such file now), and optionally a message (1 to 500 characters, without control or direction characters).",
      );
    }
    const result = await revertTo(
      { db, mounts: deps.projectMounts, log: logger },
      owner(c),
      id.data,
      seq.data,
      body.message,
      { sha256: body.base_sha256 },
      body.path,
    );
    return historyAnswer(c, result);
  });

  /** GV5: the head as a zip (readers may download every file anyway). */
  app.get("/:id/download", async (c) => {
    const blobs = deps.blobs;
    if (!blobs) return noStorage(c);
    let slug = "";
    let projectId = "";
    const allowed = await withProject(c, "view", (_tx, access) => {
      slug = access.project.slug;
      projectId = access.project.id;
      return Promise.resolve(c.body(null, 200));
    });
    if (allowed.status !== 200) return allowed;
    const body = Readable.toWeb(
      Readable.from(headZip(db, blobs, c.get("team").id, projectId, slug)),
    ) as ReadableStream<Uint8Array>;
    return new Response(body, {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-disposition": attachmentDisposition(`${slug}.zip`),
        "cache-control": "private, no-store",
      },
    });
  });

  return app;
}
