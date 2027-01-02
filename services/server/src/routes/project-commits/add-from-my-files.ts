import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import {
  ADD_FILES_MAX,
  addFromMyFilesRequestSchema,
  addFromMyFilesTargetSchema,
  WORKSPACE_SYNC_WAIT_MS,
} from "@kaiju/protocol";
import { type TeamVariables } from "../../authz/middleware.js";
import { invalidRequest, param, parseBody } from "../../http/request.js";
import { addFromMyFiles, previewAdd, type AddResult } from "../../projects/add-from-my-files.js";
import { memberOnly } from "../attached-folders.js";
import { admitPreview, FILES_CHANGED } from "../share-preview.js";
import { saveAnswers } from "./save-answers.js";
import { fail, idParam, notFound, type CommitKit, type Ctx } from "./shared.js";

/** 1,000 choices, each with a path of 1,024 bytes and a name, with every character escaped. */
const ADD_MAX_BODY_BYTES = 8 * 1024 * 1024;

/**
 * `POST /v1/projects/:id/add-from-my-files` and its preview (KOBE-1206, Shared Folders UI7; contract
 * `packages/protocol/src/add-from-my-files.ts`). It makes private files readable for the whole
 * Workspace, which is a member's own decision: an agent is refused (SE4).
 */
export function addFromMyFilesRoutes(kit: CommitKit): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const { deps, owner, commitDeps } = kit;
  const { answer, mayNotSave, admitSave } = saveAnswers(kit);

  const notDone = (c: Ctx, r: Exclude<AddResult, { status: "added" }>): Response => {
    if (r.status === "refused") {
      return r.error === "legal_hold"
        ? fail(
            c,
            409,
            "legal_hold",
            "Your files are under a legal hold, so they can't leave My files. Copy them instead.",
          )
        : answer(c, r);
    }
    if (r.status === "taken") {
      return fail(
        c,
        409,
        "names_taken",
        r.taken.length === 1
          ? `There is a file or folder named ${r.taken[0]?.path ?? ""} already. Nothing was saved.`
          : `${r.taken.length} names are taken already. Nothing was saved.`,
        { taken: r.taken },
      );
    }
    const at = r.path ?? "";
    const invalid = (message: string) => fail(c, 422, "invalid_input", message);
    switch (r.error) {
      case "not_found":
        return fail(c, 404, "source_missing", `${at} is not in My files.`);
      case "outside_my_files":
        return invalid(
          "Only files and folders of My files can be added (not the uploads folder or a project's files).",
        );
      case "too_many_at_once":
        return invalid(
          `At most ${ADD_FILES_MAX.toLocaleString("en-US")} files can be added at once.`,
        );
      case "conflict_source":
        return invalid(
          `Resolve the conflict copy first: keep what you need and delete it (${at}).`,
        );
      case "files_changed":
        return fail(c, 409, "files_changed", FILES_CHANGED);
      case "folder_gone":
        return fail(c, 409, "folder_gone", `The folder ${at} is no longer there.`);
      case "path_clash":
        return fail(
          c,
          409,
          "path_clash",
          `${at} is a file, and a folder of that name can't be next to it. Rename one of them first.`,
        );
    }
  };

  const noAgent = createMiddleware<{ Variables: TeamVariables }>(async (c, next) => {
    const agent = memberOnly(c, "Only a member can share files of My files.");
    if (agent) return agent;
    await next();
  });
  const size = bodyLimit({
    maxSize: ADD_MAX_BODY_BYTES,
    onError: (c) =>
      c.json({ code: "payload_too_large", message: "That names too much at once." }, 413),
  });
  /** The running sandbox pushes first, so that the newest edits go along. */
  const settle = (c: Ctx) => deps.sandboxWire.syncWorkspace(owner(c), WORKSPACE_SYNC_WAIT_MS);

  app.post("/:id/add-from-my-files/preview", noAgent, size, async (c) => {
    const id = param(c, "id", idParam);
    if (!id.success) return notFound(c);
    const refused = await mayNotSave(c, id.data);
    if (refused) return refused;
    const body = await parseBody(c, addFromMyFilesTargetSchema);
    if (!body) return invalidRequest(c, "Give paths (1 to 100) and optionally a folder.");
    const limited = await admitPreview(c, deps.database.db);
    if (limited) return limited;
    await settle(c);
    const preview = await previewAdd(commitDeps(), owner(c), id.data, body);
    return "status" in preview ? notDone(c, preview) : c.json(preview);
  });

  app.post("/:id/add-from-my-files", noAgent, admitSave, size, async (c) => {
    const id = param(c, "id", idParam);
    if (!id.success) return notFound(c);
    const body = await parseBody(c, addFromMyFilesRequestSchema);
    if (!body) {
      return invalidRequest(
        c,
        "Give paths (1 to 100), mode (copy or move), the preview's files_sha256 and optionally a folder and choices.",
      );
    }
    await settle(c);
    const result = await addFromMyFiles(commitDeps(), owner(c), id.data, body);
    if (result.status !== "added") return notDone(c, result);
    const { saved, added } = result;
    return c.json(
      saved.status === "saved"
        ? { status: "saved", seq: saved.seq, commit_id: saved.commitId, added }
        : { status: "unchanged", added },
    );
  });

  return app;
}
