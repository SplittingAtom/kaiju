import { createMiddleware } from "hono/factory";
import { withTeam } from "@kaiju/db";
import { type TeamVariables } from "../../authz/middleware.js";
import { invalidRequest, param } from "../../http/request.js";
import { admitOperation, OPERATION_LIMITS, rateLimited } from "../../operation-limits.js";
import { loadAccess } from "../../projects/access.js";
import { fileTooLargeMessage, maxFileBytesOf, tooManyFilesMessage } from "../../projects/limits.js";
import { projectWriteBlock } from "../../projects/repo-state.js";
import { type SaveResult } from "../../projects/save.js";
import { fail, forbidden, idParam, notFound, refusal, type CommitKit, type Ctx } from "./shared.js";

const REVIEW_MODE =
  "This project reviews changes: check it out, edit the files and commit, instead of saving directly.";

/** What every route that saves directly shares: who may, how often, and how the save answers. */
export function saveAnswers(kit: CommitKit) {
  const { db, owner, commitDeps } = kit;

  const quota = (c: Ctx, limit: "bytes" | "objects") =>
    fail(
      c,
      507,
      "quota_exceeded",
      limit === "objects"
        ? "The save would pass your workspace's object budget."
        : "The save would pass your workspace's storage quota.",
      { limit },
    );

  const answer = (c: Ctx, r: SaveResult): Response => {
    switch (r.status) {
      case "saved":
        return c.json({
          status: "saved",
          seq: r.seq,
          commit_id: r.commitId,
          files: r.files.map((f) => ({ path: f.path, sha256: f.sha256, size_bytes: f.size })),
        });
      case "unchanged":
        return c.json({ status: "unchanged" });
      case "conflict":
        return fail(
          c,
          409,
          "save_conflict",
          r.conflicts.length === 1
            ? `${r.conflicts[0]?.path ?? "A file"} is no longer as it was when you opened it. Nothing was saved.`
            : `${r.conflicts.length} files are no longer as they were when you opened them. Nothing was saved.`,
          { head_seq: r.headSeq, conflicts: r.conflicts },
        );
      case "refused":
        break;
    }
    const at = r.path ?? "A file";
    switch (r.error) {
      case "checkout_required":
        return fail(c, 409, "checkout_required", REVIEW_MODE);
      case "invalid_changes":
        return invalidRequest(c, `The save changes ${at} twice, or moves it to where it is.`);
      case "invalid_path":
        return fail(c, 422, "invalid_input", `${at} can't be used here: its path is too long.`);
      case "conflict_file":
        return fail(
          c,
          422,
          "invalid_input",
          `${at} has the name of a conflict copy: save it under another name.`,
        );
      case "file_too_large": {
        const message = fileTooLargeMessage(maxFileBytesOf(commitDeps().limits), r.path);
        return fail(c, 413, "file_too_large", message);
      }
      case "too_many_files":
        return fail(c, 422, "too_many_files", tooManyFilesMessage(r.kind ?? "project", r.path));
      case "source_missing":
        return fail(c, 404, "source_missing", `${at} is not in My files.`);
      case "source_changed":
        return fail(c, 409, "source_changed", `${at} changed in My files. Nothing was saved.`);
      case "upload_missing":
        return fail(c, 409, "upload_missing", `The upload for ${at} is gone: upload it again.`);
      case "quota_exceeded":
        return quota(c, r.limit ?? "bytes");
      case "busy":
        c.header("Retry-After", "2");
        return fail(c, 503, "busy", "Others are saving here at the same time. Try again.");
      default:
        return refusal(c, {
          status: "refused",
          error: r.error,
          ...(r.limitBytes === undefined ? {} : { limitBytes: r.limitBytes }),
        });
    }
  };

  /** Why the caller can't save here now, before any of the request's body is read. */
  const mayNotSave = (c: Ctx, projectId: string): Promise<Response | undefined> => {
    const viewer = owner(c);
    return withTeam(db, viewer.teamId, async (tx) => {
      const access = await loadAccess(tx, viewer, projectId);
      if (!access) return notFound(c);
      if (!access.can.edit) return forbidden(c);
      if (access.project.archivedAt !== null) {
        return answer(c, { status: "refused", error: "archived" });
      }
      const block = await projectWriteBlock(tx, viewer.teamId, projectId);
      if (block !== null) return answer(c, { status: "refused", error: block });
      return access.saveMode === "direct"
        ? undefined
        : answer(c, { status: "refused", error: "checkout_required" });
    });
  };

  /** Rights first, then the rate limit, before the body is read. */
  const admitSave = createMiddleware<{ Variables: TeamVariables }>(async (c, next) => {
    const id = param(c, "id", idParam);
    if (!id.success) return notFound(c);
    const refusedNow = await mayNotSave(c, id.data);
    if (refusedNow) return refusedNow;
    const verdict = await admitOperation(db, OPERATION_LIMITS.projectSave, owner(c).userId);
    if (!verdict.allowed) return rateLimited(c, OPERATION_LIMITS.projectSave, verdict);
    await next();
  });
  return { quota, answer, mayNotSave, admitSave };
}
