import { createHash } from "node:crypto";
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
import { isInternalPath } from "../workspace-files/paths.js";
import type { WorkspaceSync } from "../workspace-sync/service.js";
import { workspaceBlobKey } from "../workspace-sync/keys.js";
import type { WorkspaceOwner } from "../workspace-sync/keys.js";
import { readCappedStream } from "../http/read-capped.js";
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
  team: uuidSchema,
  version: z.enum(["proposed", "base"]).optional(),
});

const notFound = (c: Ctx) => c.json({ code: "not_found", message: "No such proposal." }, 404);
const tooLarge = (c: Ctx) =>
  c.json({ code: "file_too_large", message: "This file is too large to show." }, 413);
const unavailable = (c: Ctx) =>
  c.json({ code: "content_unavailable", message: "The file's content is unavailable." }, 503);

/**
 * The caller's own proposal: recorded in a run of a live conversation the caller owns, in the
 * active team. A run's events are compacted 7 days after it ended (D18): the proposal goes with them.
 */
async function findOwnProposal(
  tx: KaijuTx,
  owner: WorkspaceOwner,
  proposalId: string,
): Promise<FileEditProposedPayload | undefined> {
  const res = await tx.execute<{ payload: unknown }>(sql`
    SELECT e.payload FROM run_events e
      JOIN runs r ON r.team_id = e.team_id AND r.id = e.run_id
      JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
     WHERE e.team_id = ${owner.teamId} AND r.team_id = ${owner.teamId}
       AND t.team_id = ${owner.teamId} AND t.owner_user_id = ${owner.userId}
       AND t.deleted_at IS NULL
       AND e.type = 'file.edit_proposed' AND e.payload->>'proposal_id' = ${proposalId}
     ORDER BY e.created_at, e.seq
     LIMIT 1`);
  const parsed = fileEditProposedPayloadSchema.safeParse(res.rows[0]?.payload);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Where the base version's content is kept: a live file of the caller's workspace with that
 * content (the proposal's own path first), else the workspace's own content-addressed copy while
 * it is held. Undefined when neither holds it any more.
 */
async function findBase(
  tx: KaijuTx,
  owner: WorkspaceOwner,
  prefix: string,
  path: string,
  sha256: string,
): Promise<{ readonly key: string; readonly size: number } | undefined> {
  const live = await tx.execute<{ blob_key: string; size: string | number }>(sql`
    SELECT blob_key, size FROM workspace_files
     WHERE team_id = ${owner.teamId} AND user_id = ${owner.userId}
       AND NOT deleted AND sha256 = ${sha256}
     ORDER BY (path = ${path}) DESC, path
     LIMIT 1`);
  const file = live.rows[0];
  if (file) return { key: file.blob_key, size: Number(file.size) };
  const held = await tx.execute<{ size: string | number }>(sql`
    SELECT size FROM workspace_blobs
     WHERE team_id = ${owner.teamId} AND user_id = ${owner.userId} AND sha256 = ${sha256}
       AND NOT deleting AND lost_at IS NULL`);
  const blob = held.rows[0];
  return blob
    ? { key: workspaceBlobKey(prefix, owner, sha256), size: Number(blob.size) }
    : undefined;
}

type Found =
  | { readonly kind: "text"; readonly bytes: Buffer }
  | { readonly kind: "object"; readonly key: string; readonly sha256: string }
  | "not_found"
  | "not_frameable"
  | "too_large"
  | "no_storage";

async function readBase(sync: WorkspaceSync, key: string, sha256: string) {
  const object = await sync.objects.get(key);
  if (!object) return "unavailable" as const;
  if (object.size > WORKSPACE_FRAME_MAX_BYTES) {
    object.body.destroy();
    return "too_large" as const;
  }
  const bytes = await readCappedStream(object.body, WORKSPACE_FRAME_MAX_BYTES);
  if (bytes === undefined) return "too_large" as const;
  // Content-addressed: anything but the recorded version is never shown as it.
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) return "unavailable" as const;
  return bytes;
}

/**
 * `GET /v1/workspace/proposal-frame?proposal=&team=[&version=base]` (KOBE-873, spec
 * html-iteration HI8): a pending `propose_file_edit` proposal to an HTML file, as the document of
 * the review's New version frame, or with `version=base` the version it was based on (the Old
 * version frame, also once the file has moved on). Served exactly like `GET /v1/workspace/frame`
 * (KOBE-268): `FRAME_HEADERS` (CSP `sandbox` without `allow-same-origin`: an opaque origin, no
 * cookies, no network), only for iframe navigations from Kaiju's own page, only for the active
 * team the page names, only `.html`/`.htm`, at most {@link WORKSPACE_FRAME_MAX_BYTES}, the WebRTC
 * guard first, and audited like downloads. Only the member who owns the conversation the proposal
 * was made in: the owner comes from the session, never the request; anyone else gets 404.
 * Mounted on its own (the proposed content lives in the run event), so it is there without
 * workspace storage; the base version needs storage (503 without it).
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
    const { proposal: proposalId, team, version = "proposed" } = query.data;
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
      const proposal = await findOwnProposal(tx, owner, proposalId);
      if (!proposal || isInternalPath(proposal.path)) return "not_found";
      if (!HTML_FILE.test(proposal.path)) return "not_frameable";
      let result: Found;
      let bytes: number;
      if (version === "proposed") {
        const text = Buffer.from(proposal.content, "utf8");
        if (text.length > WORKSPACE_FRAME_MAX_BYTES) return "too_large";
        result = { kind: "text", bytes: text };
        bytes = text.length;
      } else {
        if (proposal.base_sha256 === undefined) return "not_found";
        if (!sync) return "no_storage";
        const base = await findBase(tx, owner, sync.prefix, proposal.path, proposal.base_sha256);
        if (!base) return "not_found";
        if (base.size > WORKSPACE_FRAME_MAX_BYTES) return "too_large";
        result = { kind: "object", key: base.key, sha256: proposal.base_sha256 };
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
          { code: "sandbox_unavailable", message: "Workspace storage is not configured." },
          503,
        );
    }
    if (found.kind === "text") {
      return new Response(workspaceFrameDocument(found.bytes), { headers: FRAME_HEADERS });
    }
    try {
      const bytes = await readBase(sync as WorkspaceSync, found.key, found.sha256);
      if (bytes === "too_large") return tooLarge(c);
      if (bytes === "unavailable") return unavailable(c);
      return new Response(workspaceFrameDocument(bytes), { headers: FRAME_HEADERS });
    } catch (err) {
      logger.error({ err, teamId: owner.teamId }, "proposal frame base unreadable");
      return unavailable(c);
    }
  });

  return app;
}
