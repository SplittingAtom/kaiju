import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  UPLOAD_DEFAULT_MAX_FILE_BYTES,
  workspaceSaveQuerySchema,
  type WorkspaceFileError,
  type WorkspaceSaveConflict,
} from "@kaiju/protocol";
import { withTeam } from "@kaiju/db";
import type { TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { logger } from "../logger.js";
import { DEFAULT_UPLOAD_SETTINGS } from "../uploads/settings.js";
import { fileEntry } from "../workspace-files/browse.js";
import { isInternalPath, isReadOnlyPath } from "../workspace-files/paths.js";
import { saveWorkspaceFile } from "../workspace-files/save.js";
import { findCommittedProposal, type VersionIntent } from "../workspace-files/versions.js";
import { checkoutSlugs } from "../workspace-sync/checkouts.js";
import type { WorkspaceSync } from "../workspace-sync/service.js";

type Ctx = Context<{ Variables: TeamVariables }>;

const fail = (
  c: Ctx,
  status: 400 | 403 | 404 | 413 | 502 | 503 | 507,
  code: WorkspaceFileError["code"] | "invalid_request",
  message: string,
) => c.json({ code, message }, status);

/**
 * `PUT /v1/workspace/file?path=&base_sha256=` (KOBE-462, contract file-editor.ts, spec FE4): the
 * file editor's save into the caller's own workspace. Whoever may upload may save (`team.chat`,
 * the owner from the session, never the request); the same path rules, size limit, quotas and
 * read-only areas as the browser upload. Agent-internal paths are not found. Without
 * `base_sha256` it creates a new file (KOBE-591: accepting a proposed new file). KOBE-877: the
 * save records the file's versions (`member_save`, or `proposal_commit` with `proposal`/`thread`).
 */
export function registerWorkspaceSave(
  app: Hono<{ Variables: TeamVariables }>,
  deps: ServerDeps,
  sync: WorkspaceSync,
): void {
  const maxBytes = Math.min(sync.limits.maxFileBytes, UPLOAD_DEFAULT_MAX_FILE_BYTES);
  app.put(
    "/file",
    bodyLimit({
      maxSize: maxBytes,
      onError: (c) =>
        c.json(
          { code: "file_too_large", message: `Files over ${maxBytes} bytes are not accepted.` },
          413,
        ),
    }),
    async (c) => {
      const query = workspaceSaveQuerySchema.safeParse(
        Object.fromEntries(new URL(c.req.url).searchParams),
      );
      if (!query.success) {
        return fail(c, 400, "invalid_request", "Name the file and the version you edited.");
      }
      const { path, base_sha256: baseSha256, proposal, thread } = query.data;
      if (isInternalPath(path)) return fail(c, 404, "not_found", "No such file or folder.");
      const owner = { teamId: c.get("team").id, userId: c.get("user").id };
      // CM3 (KOBE-579): a path inside the caller's own checkout is writable. KOBE-877: a commit
      // names the caller's own proposal to this file, whose run and summary its version keeps.
      const found = await withTeam(deps.database.db, owner.teamId, async (tx) => ({
        checkouts: await checkoutSlugs(tx, owner),
        committed:
          proposal !== undefined && thread !== undefined
            ? await findCommittedProposal(tx, owner, thread, proposal)
            : undefined,
      }));
      if (isReadOnlyPath(path, found.checkouts)) {
        return fail(c, 403, "read_only", "Project files and thread uploads are read-only here.");
      }
      // A proposal that cannot be verified (its run's events compacted, another member's or
      // another file's) never blocks the save and is never named: a plain member save.
      const version: VersionIntent =
        found.committed !== undefined && found.committed.path === path
          ? { origin: "proposal_commit", proposal: found.committed }
          : { origin: "member_save" };
      const content = Buffer.from(await c.req.arrayBuffer());
      const result = await saveWorkspaceFile(deps.database.db, sync, owner, {
        path,
        baseSha256,
        content,
        limitBytes: maxBytes,
        teamQuotaDefaultBytes: (deps.uploads ?? DEFAULT_UPLOAD_SETTINGS).defaultQuotaBytes,
        version,
      }).catch((err: unknown) => {
        logger.error({ err, teamId: owner.teamId }, "workspace save failed");
        return undefined;
      });
      if (result === undefined) {
        return fail(c, 502, "sandbox_unavailable", "The file could not be saved; try again.");
      }
      if (result.ok) return c.json(fileEntry(result.entry), 200);
      if ("current" in result) {
        const body: WorkspaceSaveConflict = {
          code: result.code,
          message: result.message,
          current: result.current,
        };
        return c.json(body, 409);
      }
      if ("limit" in result && result.limit !== undefined) {
        return c.json({ code: result.code, message: result.message, limit: result.limit }, 507);
      }
      return fail(c, result.status as 413 | 502 | 503 | 507, result.code, result.message);
    },
  );
}
