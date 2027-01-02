import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { Readable } from "node:stream";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { projectSaveRequestSchema, workspacePathSchema } from "@kaiju/protocol";
import { type TeamVariables } from "../../authz/middleware.js";
import { invalidRequest, param, parseBody } from "../../http/request.js";
import { admitOperation, OPERATION_LIMITS, rateLimited } from "../../operation-limits.js";
import { maxFileBytesOf, uploadsWaitingMessage } from "../../projects/limits.js";
import { saveDirectly } from "../../projects/save.js";
import { MAX_WAITING_UPLOADS, stageUpload } from "../../projects/uploads.js";
import { DEFAULT_MAX_WAITING_BYTES } from "../../uploads/settings.js";
import { saveAnswers } from "./save-answers.js";
import { fail, idParam, noStorage, notFound, type CommitKit } from "./shared.js";

/** 1,000 moves between 1,024-byte paths, with every character escaped (three times the bytes). */
const SAVE_MAX_BODY_BYTES = 8 * 1024 * 1024;

/** Saving directly (KOBE-1202; `packages/protocol/src/project-saves.ts`): uploads, then one save. */
export function projectSaveRoutes(kit: CommitKit): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const { db, owner, commitDeps } = kit;
  const { quota, answer, mayNotSave, admitSave } = saveAnswers(kit);

  /** The raw bytes of one file for a save. The rights are checked again by the save itself. */
  app.post("/:id/uploads", async (c) => {
    const id = param(c, "id", idParam);
    if (!id.success) return notFound(c);
    const path = workspacePathSchema.safeParse(c.req.query("path"));
    if (!path.success) return invalidRequest(c, "Give the file's path in the project as `path`.");
    const size = Number(c.req.header("content-length") ?? "NaN");
    if (!Number.isSafeInteger(size) || size < 0) {
      return fail(c, 411, "invalid_input", "Content-Length is required.");
    }
    const viewer = owner(c);
    const refusedNow = await mayNotSave(c, id.data);
    if (refusedNow) return refusedNow;
    const deps = commitDeps();
    if (size > maxFileBytesOf(deps.limits)) {
      return answer(c, { status: "refused", error: "file_too_large", path: path.data });
    }
    const verdict = await admitOperation(db, OPERATION_LIMITS.projectUpload, viewer.userId);
    if (!verdict.allowed) return rateLimited(c, OPERATION_LIMITS.projectUpload, verdict);
    const raw = c.req.raw.body;
    const body = raw
      ? Readable.fromWeb(raw as WebReadableStream<Uint8Array>)
      : Readable.from([Buffer.alloc(0)]);
    const maxWaitingBytes = kit.settings().maxWaitingBytes ?? DEFAULT_MAX_WAITING_BYTES;
    const stored = await stageUpload({ ...deps, maxWaitingBytes }, viewer, id.data, {
      size,
      body,
    });
    if (stored.ok) return c.json(stored.upload, 201);
    if (stored.error === "quota_exceeded") return quota(c, stored.limit);
    if (stored.error === "uploads_waiting") {
      return fail(
        c,
        507,
        "uploads_waiting",
        uploadsWaitingMessage(stored.maxBytes, MAX_WAITING_UPLOADS),
      );
    }
    if (stored.error === "size_mismatch") {
      return invalidRequest(c, "The file did not arrive whole. Upload it again.");
    }
    return noStorage(c);
  });

  /** Every change of the request as one version, or none of them. */
  const saveSize = bodyLimit({
    maxSize: SAVE_MAX_BODY_BYTES,
    onError: (c) =>
      c.json({ code: "payload_too_large", message: "That save names too much at once." }, 413),
  });

  app.post("/:id/save", admitSave, saveSize, async (c) => {
    const id = param(c, "id", idParam);
    if (!id.success) return notFound(c);
    const body = await parseBody(c, projectSaveRequestSchema);
    if (!body) {
      return invalidRequest(
        c,
        "Give changes (1 to 1000 of put, move, delete or new_folder) and optionally a message (1 to 500 characters, without control or direction characters).",
      );
    }
    return answer(
      c,
      await saveDirectly(commitDeps(), {
        owner: owner(c),
        projectId: id.data,
        changes: body.changes,
        message: body.message,
      }),
    );
  });

  return app;
}
