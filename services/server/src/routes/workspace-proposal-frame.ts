import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { sql, withTeam, type KaijuTx } from "@kaiju/db";
import { fileEditProposedPayloadSchema, type FileEditProposedPayload } from "@kaiju/protocol";
import { recordAudit } from "../audit/record.js";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { mayLoadFrame, workspaceFrameDocument } from "../artifacts/frame-document.js";
import { FRAME_HEADERS } from "../artifacts/serve.js";
import { logger } from "../logger.js";
import { uuidSchema } from "../threads/schemas.js";
import { attachmentDisposition, isInternalPath } from "../workspace-files/paths.js";
import type { WorkspaceSync } from "../workspace-sync/service.js";
import type { WorkspaceOwner } from "../workspace-sync/keys.js";
import { loadAccess } from "../projects/access.js";
import {
  findStoredBase,
  readStoredBase,
  type StoredBase,
} from "../workspace-files/proposal-base.js";
import { WORKSPACE_FRAME_MAX_BYTES } from "./workspace-frame.js";

type Ctx = Context<{ Variables: TeamVariables }>;

/** Only proposals to these files are framed, as `GET /v1/workspace/frame`. */
const HTML_FILE = /\.html?$/i;

/**
 * Strict: unknown parameters are refused. The team is required (a frame can't send a header).
 * `version`: the proposed content (default) or the version the proposal was based on.
 */
export const proposalFrameQuerySchema = z.strictObject({
  proposal: uuidSchema,
  /** The conversation the proposal was made in (bounds the lookup to its runs). */
  thread: uuidSchema,
  team: uuidSchema,
  version: z.enum(["proposed", "base"]).optional(),
});

/** Strict: the proposal and the conversation it was made in (KOBE-878). */
export const proposalBaseQuerySchema = z.strictObject({
  proposal: uuidSchema,
  thread: uuidSchema,
});

const notFound = (c: Ctx) => c.json({ code: "not_found", message: "No such proposal." }, 404);
const tooLarge = (c: Ctx) =>
  c.json({ code: "file_too_large", message: "This file is too large to show." }, 413);
const unavailable = (c: Ctx) =>
  c.json({ code: "content_unavailable", message: "The file's content is unavailable." }, 503);

/**
 * The caller's own proposal: recorded in a run of the named conversation, which the caller owns
 * and which is not deleted, in the active team. The thread narrows the scan to that thread's runs
 * (the `(team_id, run_id, seq)` key) before the JSON field is compared. A run's events are
 * compacted 7 days after it ended (D18): the proposal goes with them. A proposal already committed
 * or discarded is still served: it is the caller's own content, and the server keeps no outcome.
 */
async function findOwnProposal(
  tx: KaijuTx,
  owner: WorkspaceOwner,
  threadId: string,
  proposalId: string,
): Promise<FileEditProposedPayload | undefined> {
  const res = await tx.execute<{ payload: unknown }>(sql`
    SELECT e.payload FROM threads t
      JOIN runs r ON r.team_id = t.team_id AND r.thread_id = t.id
      JOIN run_events e ON e.team_id = r.team_id AND e.run_id = r.id
     WHERE t.team_id = ${owner.teamId} AND t.id = ${threadId}
       AND t.owner_user_id = ${owner.userId} AND t.deleted_at IS NULL
       AND r.team_id = ${owner.teamId} AND r.thread_id = ${threadId}
       AND e.team_id = ${owner.teamId}
       AND e.type = 'file.edit_proposed' AND e.payload->>'proposal_id' = ${proposalId}
     ORDER BY e.created_at, e.seq
     LIMIT 1`);
  const parsed = fileEditProposedPayloadSchema.safeParse(res.rows[0]?.payload);
  return parsed.success ? parsed.data : undefined;
}

type Found =
  | { readonly kind: "text"; readonly bytes: Buffer }
  | { readonly kind: "object"; readonly stored: StoredBase; readonly sha256: string }
  | "not_found"
  | "not_frameable"
  | "too_large"
  | "no_storage";

const readBase = (stored: StoredBase, sha256: string) =>
  readStoredBase(stored, sha256, WORKSPACE_FRAME_MAX_BYTES);

/**
 * `GET /v1/workspace/proposal-frame?proposal=&thread=&team=[&version=base]` (KOBE-873, spec
 * html-iteration HI8): a pending `propose_file_edit` proposal to an HTML file, as the document of
 * the review's New version frame, or with `version=base` the version it was based on (the Old
 * version frame, also once the file has moved on). Served exactly like `GET /v1/workspace/frame`
 * (KOBE-268): `FRAME_HEADERS` (CSP `sandbox` without `allow-same-origin`: an opaque origin, no
 * cookies, no network), only for iframe navigations from Kaiju's own page, only for the active
 * team the page names, only `.html`/`.htm`, at most {@link WORKSPACE_FRAME_MAX_BYTES}, the WebRTC
 * guard first, and audited like downloads. Only the member who owns the conversation the proposal
 * was made in: the owner comes from the session, never the request; anyone else gets 404.
 * A proposal to a project file is served only while the caller may still view the project; its
 * base version comes from the project's own storage. Mounted on its own (the proposed content
 * lives in the run event), so it is there without workspace storage; the base version needs
 * storage (503 without it).
 */
export function workspaceProposalFrameRoutes(
  deps: ServerDeps,
  sync: WorkspaceSync | undefined,
): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  app.use(requireTeam(deps));
  app.use(requireTeamPermission("team.chat"));

  app.get("/proposal-frame", async (c) => {
    if (!mayLoadFrame(c.req.raw.headers, deps.publicUrl)) {
      return c.json({ code: "forbidden_origin", message: "Cross-origin request rejected." }, 403);
    }
    const query = proposalFrameQuerySchema.safeParse(
      Object.fromEntries(new URL(c.req.url).searchParams),
    );
    if (!query.success) {
      return c.json(
        { code: "invalid_request", message: "That is not a valid frame request." },
        400,
      );
    }
    const { proposal: proposalId, thread, team, version = "proposed" } = query.data;
    const owner = { teamId: c.get("team").id, userId: c.get("user").id };
    if (team !== owner.teamId) {
      return c.json(
        {
          code: "team_mismatch",
          message: "Your active team changed in another tab. Reload to continue.",
          activeTeamId: owner.teamId,
        },
        409,
      );
    }
    const found = await withTeam(db, owner.teamId, async (tx): Promise<Found> => {
      const proposal = await findOwnProposal(tx, owner, thread, proposalId);
      if (!proposal || isInternalPath(proposal.path)) return "not_found";
      if (!HTML_FILE.test(proposal.path)) return "not_frameable";
      // A project file: only while the caller may still view the project (either version).
      if (proposal.project_id !== undefined) {
        if (!(await loadAccess(tx, owner, proposal.project_id))) return "not_found";
      }
      let result: Found;
      let bytes: number;
      if (version === "proposed") {
        const text = Buffer.from(proposal.content, "utf8");
        if (text.length > WORKSPACE_FRAME_MAX_BYTES) return "too_large";
        result = { kind: "text", bytes: text };
        bytes = text.length;
      } else {
        if (proposal.base_sha256 === undefined) return "not_found";
        const base = await findStoredBase(tx, { blobs: deps.blobs, sync }, owner, {
          ...proposal,
          base_sha256: proposal.base_sha256,
        });
        if (typeof base === "string") return base;
        if (base.size > WORKSPACE_FRAME_MAX_BYTES) return "too_large";
        result = { kind: "object", stored: base, sha256: proposal.base_sha256 };
        bytes = base.size;
      }
      await recordAudit(tx, {
        action: "workspace.file_downloaded",
        teamId: owner.teamId,
        target: { userId: owner.userId, bytes },
      });
      return result;
    });
    switch (found) {
      case "not_found":
        return notFound(c);
      case "not_frameable":
        return c.json({ code: "not_frameable", message: "Only HTML files open in a frame." }, 400);
      case "too_large":
        return tooLarge(c);
      case "no_storage":
        return c.json(
          { code: "storage_unavailable", message: "File storage is not configured." },
          503,
        );
    }
    if (found.kind === "text") {
      return new Response(workspaceFrameDocument(found.bytes), { headers: FRAME_HEADERS });
    }
    try {
      const bytes = await readBase(found.stored, found.sha256);
      if (bytes === "too_large") return tooLarge(c);
      if (bytes === "unavailable") return unavailable(c);
      return new Response(workspaceFrameDocument(bytes), { headers: FRAME_HEADERS });
    } catch (err) {
      logger.error({ err, teamId: owner.teamId }, "proposal frame base unreadable");
      return unavailable(c);
    }
  });

  /**
   * `GET /v1/workspace/proposal-base?proposal=&thread=` (KOBE-878, html-iteration HI10): the
   * content a proposal was based on, of any file, for the review's three-way merge ("Apply to the
   * current file") once the file has moved on. The same lookup as the frame (the caller's own
   * proposal in the named conversation; a project file only while the project is viewable), the
   * same base search, SHA-256 check and 1 MB cap; answered as a download (attachment,
   * octet-stream, nosniff, no-store) and audited like one.
   */
  app.get("/proposal-base", async (c) => {
    const query = proposalBaseQuerySchema.safeParse(
      Object.fromEntries(new URL(c.req.url).searchParams),
    );
    if (!query.success) {
      return c.json({ code: "invalid_request", message: "Name the proposal and its thread." }, 400);
    }
    const owner = { teamId: c.get("team").id, userId: c.get("user").id };
    const found = await withTeam(db, owner.teamId, async (tx) => {
      const proposal = await findOwnProposal(tx, owner, query.data.thread, query.data.proposal);
      if (!proposal || isInternalPath(proposal.path)) return "not_found" as const;
      if (proposal.base_sha256 === undefined) return "not_found" as const;
      if (proposal.project_id !== undefined) {
        if (!(await loadAccess(tx, owner, proposal.project_id))) return "not_found" as const;
      }
      const base = await findStoredBase(tx, { blobs: deps.blobs, sync }, owner, {
        ...proposal,
        base_sha256: proposal.base_sha256,
      });
      if (typeof base === "string") return base;
      if (base.size > WORKSPACE_FRAME_MAX_BYTES) return "too_large" as const;
      await recordAudit(tx, {
        action: "workspace.file_downloaded",
        teamId: owner.teamId,
        target: { userId: owner.userId, bytes: base.size },
      });
      return { stored: base, sha256: proposal.base_sha256, path: proposal.path };
    });
    if (found === "not_found") return notFound(c);
    if (found === "too_large") return tooLarge(c);
    if (found === "no_storage") {
      return c.json(
        { code: "storage_unavailable", message: "File storage is not configured." },
        503,
      );
    }
    try {
      const bytes = await readBase(found.stored, found.sha256);
      if (bytes === "too_large") return tooLarge(c);
      if (bytes === "unavailable") return unavailable(c);
      return new Response(new Uint8Array(bytes), {
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(bytes.length),
          "content-disposition": attachmentDisposition(found.path),
          "x-content-type-options": "nosniff",
          "cache-control": "private, no-store",
        },
      });
    } catch (err) {
      logger.error({ err, teamId: owner.teamId }, "proposal base unreadable");
      return unavailable(c);
    }
  });

  return app;
}
