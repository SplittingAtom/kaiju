import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { Hono, type Context } from "hono";
import { isUnderLegalHold, lockLegalHolds, withTeam } from "@kaiju/db";
import {
  isMemberDropPath,
  isThreadFolderName,
  UPLOAD_DEFAULT_MAX_FILE_BYTES,
  WORKSPACE_DROP_FOLDER,
  workspaceDeleteQuerySchema,
  workspaceDownloadQuerySchema,
  workspaceListQuerySchema,
  workspacePathSchema,
  workspaceSearchQuerySchema,
  workspaceUploadFieldsSchema,
  type WorkspaceFileError,
} from "@kaiju/protocol";
import { recordAudit } from "../audit/record.js";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { logger } from "../logger.js";
import { hitSearchLimit } from "../workspace-files/search-limit.js";
import { openUpload } from "../uploads/parse.js";
import { DEFAULT_UPLOAD_SETTINGS } from "../uploads/settings.js";
import type { SandboxWaker } from "../sandbox-wire/types.js";
import {
  decodeCursor,
  fileEntry,
  LIST_MAX_ENTRIES,
  listFolder,
  liveFilesUnder,
} from "../workspace-files/browse.js";
import {
  attachmentDisposition,
  isInternalPath,
  isReadOnlyPath,
  joinPath,
} from "../workspace-files/paths.js";
import { registerNotebookOutputFrame } from "./notebook-output-frame.js";
import { registerWorkspaceChanges } from "./workspace-changes.js";
import { registerWorkspaceEvents } from "./workspace-events.js";
import { registerWorkspaceFrame } from "./workspace-frame.js";
import { registerWorkspaceFolder } from "./workspace-folder.js";
import { registerWorkspaceMove } from "./workspace-move.js";
import { registerWorkspaceSave } from "./workspace-save.js";
import { registerWorkspaceFileVersions } from "./workspace-file-versions.js";
import { deleteWorkspaceFiles } from "../workspace-files/delete.js";
import { searchFiles } from "../workspace-files/search.js";
import { uploadToWorkspace } from "../workspace-files/upload.js";
import type { WorkspaceSync } from "../workspace-sync/service.js";
import { CONTENT_MISSING, reportMissingContent } from "../workspace-sync/lost.js";
import { currentEntry, lockWorkspace } from "../workspace-sync/store.js";
import { checkoutSlugs, checkoutsHold } from "../workspace-sync/checkouts.js";
import { invalidRequest } from "../http/request.js";
import {
  OPERATION_LIMITS,
  admitOperation,
  admitSandboxWake,
  rateLimited,
} from "../operation-limits.js";

type Ctx = Context<{ Variables: TeamVariables }>;
type ErrStatus = 400 | 403 | 404 | 409 | 411 | 413 | 415 | 422 | 502 | 503 | 507;

/** File searches (the `@` picker types fast; KOBE-223 S1), shared with the note search. */
export { SEARCH_RATE_LIMIT } from "../workspace-files/search-limit.js";

/** Largest folder delete in one request (all-or-nothing, one transaction). */
const DELETE_MAX_FILES = 10_000;
/** Multipart framing allowed on top of the file itself. */
const MULTIPART_OVERHEAD = 64 * 1024;

export interface WorkspaceFilesOptions {
  readonly sync: WorkspaceSync;
  /** Wakes the caller's sandbox when the panel opens (sandbox-lifecycle's waker). */
  readonly waker: SandboxWaker;
  /** Entries per listing page (default {@link LIST_MAX_ENTRIES}; tests use small pages). */
  readonly listPageSize?: number;
  /** How long a move waits for the workspace lock (default 5 s; tests). */
  readonly moveLockTimeoutMs?: number;
  /** How long Refresh waits for the sandbox's push (KOBE-599; default 10 s; tests). */
  readonly syncWaitMs?: number;
}

const fail = (c: Ctx, status: ErrStatus, code: WorkspaceFileError["code"], message: string) =>
  c.json({ code, message }, status);
const badPath = (c: Ctx) => fail(c, 400, "invalid_path", "That is not a valid workspace path.");
const notFound = (c: Ctx) => fail(c, 404, "not_found", "No such file or folder.");
const readOnly = (c: Ctx) =>
  fail(c, 403, "read_only", "Project files and thread uploads are read-only here.");

/** All query parameters, so the strict contract schemas reject unknown ones. */
const queryOf = (c: Ctx) => Object.fromEntries(new URL(c.req.url).searchParams);

/**
 * Workspace file browser API (KOBE-148, contract packages/protocol/src/files.ts; notes in
 * docs/ledger/KOBE-148.md). Every route works on the caller's own (team, user) workspace: the owner
 * is read from the session, never from the request, so no path or parameter can name another
 * member's files. Paths are matched against the synced manifest only. Without object storage
 * (`options` undefined) every route answers 503.
 */
export function workspaceFileRoutes(
  deps: ServerDeps,
  options: WorkspaceFilesOptions | undefined,
): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  app.use(requireTeam(deps));
  app.use(requireTeamPermission("team.chat"));
  if (!options) {
    app.all("*", (c) =>
      fail(c, 503, "sandbox_unavailable", "Workspace storage is not configured."),
    );
    return app;
  }
  const { sync, waker } = options;
  const pageSize = options.listPageSize ?? LIST_MAX_ENTRIES;
  const ownerOf = (c: Ctx) => ({ teamId: c.get("team").id, userId: c.get("user").id });
  /** The caller's checked-out project slugs: writable here (KOBE-579, CM3). */
  const checkoutsOf = (c: Ctx) => {
    const owner = ownerOf(c);
    return withTeam(db, owner.teamId, (tx) => checkoutSlugs(tx, owner));
  };

  app.get("/files", async (c) => {
    const query = workspaceListQuerySchema.safeParse(queryOf(c));
    if (!query.success) return badPath(c);
    const folder = query.data.path ?? "";
    if (folder !== "" && isInternalPath(folder)) return notFound(c);
    const after = query.data.cursor === undefined ? undefined : decodeCursor(query.data.cursor);
    if (query.data.cursor !== undefined && !after) {
      return invalidRequest(c, "That cursor is not valid.");
    }
    const owner = ownerOf(c);
    const listing = await withTeam(db, owner.teamId, (tx) =>
      listFolder(tx, owner, folder, { limit: pageSize, ...(after ? { after } : {}) }),
    );
    // Folders exist only through their files: an unknown or emptied one is not found (on the
    // first page; a later page may legitimately be empty if files went away meanwhile).
    if (folder !== "" && listing.entries.length === 0 && !after) return notFound(c);
    return c.json({
      path: folder,
      entries: listing.entries,
      ...(listing.nextCursor === undefined ? {} : { next_cursor: listing.nextCursor }),
    });
  });

  /** The `@` picker (KOBE-223): the caller's own files whose path contains `q`. */
  app.get("/files/search", async (c) => {
    const query = workspaceSearchQuerySchema.safeParse(queryOf(c));
    if (!query.success) {
      return invalidRequest(c, "That is not a valid search.");
    }
    const owner = ownerOf(c);
    if (!(await hitSearchLimit(db, owner.userId))) {
      return c.json(
        { code: "rate_limited", message: "Too many file searches. Wait a moment and try again." },
        429,
      );
    }
    const entries = await withTeam(db, owner.teamId, (tx) =>
      searchFiles(tx, owner, query.data.q ?? "", query.data.limit),
    );
    return c.json({ entries });
  });

  app.get("/file", async (c) => {
    const query = workspaceDownloadQuerySchema.safeParse(queryOf(c));
    if (!query.success) return badPath(c);
    if (isInternalPath(query.data.path)) return notFound(c);
    const owner = ownerOf(c);
    const entry = await withTeam(db, owner.teamId, async (tx) => {
      const found = await currentEntry(tx, owner, query.data.path);
      if (!found || found.deleted || found.blobKey === null) return undefined;
      await recordAudit(tx, {
        action: "workspace.file_downloaded",
        teamId: owner.teamId,
        target: { userId: owner.userId, bytes: found.size },
      });
      return found;
    });
    if (!entry?.blobKey) return notFound(c);
    const object = await sync.objects.get(entry.blobKey).catch((err: unknown) => {
      logger.error({ err, teamId: owner.teamId }, "workspace file unreadable");
      return "unavailable" as const;
    });
    if (object === "unavailable") {
      return fail(c, 503, "sandbox_unavailable", "File storage is unavailable; try again.");
    }
    if (!object) {
      // The file is there; its saved copy is not: the sandbox resends it (KOBE-475).
      await reportMissingContent(db, owner, entry, sync.prefix, logger);
      return fail(c, 503, "content_missing", CONTENT_MISSING);
    }
    return new Response(Readable.toWeb(object.body) as ReadableStream, {
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(object.size),
        "content-disposition": attachmentDisposition(query.data.path),
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
      },
    });
  });

  app.post("/files", async (c) => {
    if (!c.req.header("content-type")?.toLowerCase().startsWith("multipart/form-data")) {
      return c.json({ code: "invalid_request", message: "Send multipart/form-data." }, 415);
    }
    const maxBytes = Math.min(sync.limits.maxFileBytes, UPLOAD_DEFAULT_MAX_FILE_BYTES);
    const length = Number(c.req.header("content-length") ?? "NaN");
    if (!Number.isSafeInteger(length) || length < 0) {
      return c.json({ code: "invalid_request", message: "Content-Length is required." }, 411);
    }
    if (length > maxBytes + MULTIPART_OVERHEAD) {
      return fail(c, 413, "file_too_large", `Files over ${maxBytes} bytes are not accepted.`);
    }
    const body = c.req.raw.body;
    if (!body) return invalidRequest(c, "Malformed upload.");
    // KOBE-813: the composer's upload limit; one request carries one file, as `POST /v1/uploads`.
    const limit = OPERATION_LIMITS.upload;
    const verdict = await admitOperation(db, limit, c.get("user").id);
    if (!verdict.allowed) return rateLimited(c, limit, verdict);
    // Streamed: the file reaches object storage without ever being held (KOBE-184).
    const opened = await openUpload(
      c.req.header("content-type"),
      Readable.fromWeb(body as WebReadableStream<Uint8Array>),
      workspaceUploadFieldsSchema,
    );
    if (!opened.ok) return invalidRequest(c, opened.reason);
    const { upload } = opened;
    const refuse = (res: Response): Response => {
      upload.file.destroy();
      return res;
    };
    const folder = upload.fields.path ?? "";
    const target = joinPath(folder, upload.name);
    if (!workspacePathSchema.safeParse(target).success || isInternalPath(target)) {
      return refuse(badPath(c));
    }
    // The rail drop (CE5, KOBE-199): `uploads/<name>` is the member's; thread folder names are not.
    if (folder === WORKSPACE_DROP_FOLDER && isThreadFolderName(upload.name)) {
      return refuse(fail(c, 400, "invalid_path", "That name is kept for thread uploads."));
    }
    if (isReadOnlyPath(target, await checkoutsOf(c))) return refuse(readOnly(c));
    const result = await uploadToWorkspace(db, sync, ownerOf(c), target, {
      body: upload.file,
      limitBytes: maxBytes,
      teamQuotaDefaultBytes: (deps.uploads ?? DEFAULT_UPLOAD_SETTINGS).defaultQuotaBytes,
      drop: isMemberDropPath(target),
    });
    if (!result.ok) {
      // GV2: a quota refusal names the object budget when that was the limit.
      return result.limit === undefined
        ? fail(c, result.status, result.code, result.message)
        : c.json(
            { code: result.code, message: result.message, limit: result.limit },
            result.status,
          );
    }
    return c.json(fileEntry(result.entry), 201);
  });

  app.delete("/files", async (c) => {
    const query = workspaceDeleteQuerySchema.safeParse(queryOf(c));
    if (!query.success) return badPath(c);
    const { path } = query.data;
    if (isInternalPath(path)) return badPath(c);
    if (isReadOnlyPath(path, await checkoutsOf(c))) return readOnly(c);
    // A member's drop (KOBE-199) deletes that one file only, never anything under the same name.
    const drop = isMemberDropPath(path);
    const owner = ownerOf(c);
    const outcome = await withTeam(db, owner.teamId, async (tx) => {
      // Deleting lets the workspace collector free content later: never past a legal hold.
      await lockLegalHolds(tx);
      if (await isUnderLegalHold(tx, owner.teamId, owner.userId)) return "held" as const;
      // KOBE-579: inside a project folder only while the checkout holds, read under the lock.
      await lockWorkspace(tx, owner);
      if (!(await checkoutsHold(tx, owner, [path]))) return "read_only" as const;
      const under = await liveFilesUnder(tx, owner, path, DELETE_MAX_FILES + 1);
      const files = drop ? under.filter((f) => f.path === path) : under;
      if (files.length === 0) return "missing" as const;
      if (files.length > DELETE_MAX_FILES) return "too_many" as const;
      await deleteWorkspaceFiles(tx, sync, owner, files);
      return "deleted" as const;
    });
    switch (outcome) {
      case "held":
        return fail(
          c,
          409,
          "legal_hold",
          "This workspace is under a legal hold; nothing can be deleted.",
        );
      case "missing":
        return notFound(c);
      case "read_only":
        return readOnly(c);
      case "too_many":
        return fail(
          c,
          422,
          "invalid_path",
          "That folder holds too many files; delete subfolders first.",
        );
      case "deleted":
        return c.body(null, 204);
    }
  });

  registerWorkspaceFrame(app, deps, sync);
  registerNotebookOutputFrame(app, deps);
  registerWorkspaceMove(app, deps, sync, options.moveLockTimeoutMs);
  registerWorkspaceFolder(app, deps, sync);
  registerWorkspaceSave(app, deps, sync);
  registerWorkspaceFileVersions(app, deps, sync);
  registerWorkspaceChanges(app, deps);
  registerWorkspaceEvents(app, deps, {
    waker,
    ...(options.syncWaitMs === undefined ? {} : { syncWaitMs: options.syncWaitMs }),
  });

  /** The panel opened: start the caller's sandbox so live files and the next sync are ready. */
  app.post("/wake", async (c) => {
    const owner = ownerOf(c);
    // KOBE-813: starting an asleep sandbox counts; the panel keeps the last synced files.
    const verdict = await admitSandboxWake(db, deps.sandboxWire.router, owner);
    if (!verdict.allowed) return rateLimited(c, OPERATION_LIMITS.sandboxWake, verdict);
    void waker.wake(owner).catch((err: unknown) => {
      logger.warn({ err, teamId: owner.teamId }, "workspace panel wake failed");
    });
    return c.json({ status: "waking" }, 202);
  });

  return app;
}
