import { getMembership, sql, withTeam } from "@kaiju/db";
import { skillDraftChangesQuerySchema } from "@kaiju/protocol";
import { Hono } from "hono";
import { z } from "zod";
import type { TeamVariables } from "../../authz/middleware.js";
import { teamRoleAllows } from "../../authz/permissions.js";
import { SSE_HEADERS, nodeResponseDestroyer } from "../../http/sse.js";
import { param } from "../../http/request.js";
import { hitRateLimit } from "../../rate-limit.js";
import { createDraftChangeStream, readDraftChange } from "../../skills/drafts/change-stream.js";
import { queuedEdits } from "../../skills/drafts/queued-edits.js";
import { visibleDraft } from "../../skills/drafts/records.js";
import { restoreDraft, undoDraft } from "../../skills/drafts/restore.js";
import { listRevisions, readBlob, type RevisionRow } from "../../skills/drafts/revisions.js";
import { readDraft } from "../../skills/drafts/service.js";
import { DRAFT_WRITE_RATE, pathFromUrl } from "../../skills/drafts/files.js";
import { draftJson, error, idSchema, ifMatch, type Ctx, type DraftKit } from "./shared.js";

/**
 * Draft revisions, Undo and live changes (KOBE-961, skill builder SB-8..SB-10, SB-D4): the kept
 * revisions with who made each and the files after it, a file's content at a revision, Undo and
 * restore under `If-Match`, and `GET /:id/changes`, the `skill_draft.changed` stream. Every route
 * answers only for a draft the caller may edit (its author; co-editors of a shared draft), as the
 * other draft routes; anything else is a 404.
 */

/** The file path after `/<id>/revisions/<rev>/files/`, decoded segment by segment. */
function revisionPath(c: Ctx, id: string, rev: number): string | null {
  const pathname = new URL(c.req.url).pathname;
  const marker = `/${id}/revisions/${rev}/files/`;
  const at = pathname.indexOf(marker);
  return at < 0 ? null : pathFromUrl(pathname.slice(at + marker.length));
}

const revSchema = z.coerce.number().int().positive().max(2147483647);

const revisionJson = (r: RevisionRow, names: ReadonlyMap<string, string>) => ({
  rev: r.rev,
  author: { kind: r.authorKind, userId: r.authorUserId, name: names.get(r.authorUserId) ?? null },
  runId: r.runId,
  summary: r.summary,
  at: r.createdAt,
  restoredFrom: r.restoredFrom,
  squashed: r.squashed,
  files: [...r.files].map(([path, sha256]) => ({ path, sha256 })),
});

export function draftRevisionRoutes(kit: DraftKit): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const { deps, db, ctxOf, failure } = kit;

  app.get("/:id/revisions", async (c) => {
    const id = param(c, "id", idSchema);
    const ctx = ctxOf(c);
    const found = id.success ? await readDraft(ctx, id.data) : null;
    if (!id.success || !found) return error(c, 404, "not_found", "No such draft.");
    const { revisions, queued, names } = await withTeam(db, ctx.teamId, async (tx) => {
      const revisions = await listRevisions(tx, ctx.teamId, id.data);
      const ids = [...new Set(revisions.map((r) => r.authorUserId))];
      const rows = ids.length
        ? await tx.execute<{ id: string; name: string | null }>(
            sql`SELECT id, name FROM users WHERE id IN ${ids}`,
          )
        : { rows: [] };
      const names = new Map(rows.rows.map((u) => [u.id, u.name ?? ""]));
      return { revisions, queued: await queuedEdits(tx, ctx.teamId, id.data), names };
    });
    c.header("ETag", `"${found.draft.rev}"`);
    return c.json({
      draft: draftJson(found.draft, c.get("user").id),
      agentTurn: found.agentTurn,
      revisions: revisions.map((r) => revisionJson(r, names)),
      queued: queued.map((q) => ({
        path: q.path,
        deleted: q.sha256 === null,
        author: { userId: q.authorUserId, name: q.authorName },
        queuedAt: q.queuedAt,
      })),
    });
  });

  app.get("/:id/revisions/:rev/files/*", async (c) => {
    const id = param(c, "id", idSchema);
    const rev = param(c, "rev", revSchema);
    const path = id.success && rev.success ? revisionPath(c, id.data, rev.data) : null;
    if (!id.success || !rev.success || path === null)
      return error(c, 404, "not_found", "No such file.");
    const ctx = ctxOf(c);
    const file = await withTeam(db, ctx.teamId, async (tx) => {
      if (!(await visibleDraft(tx, ctx.teamId, id.data, ctx.viewer))) return null;
      const revision = (await listRevisions(tx, ctx.teamId, id.data)).find(
        (r) => r.rev === rev.data,
      );
      const sha256 = revision?.files.get(path);
      return sha256 ? readBlob(tx, ctx.teamId, id.data, sha256) : null;
    });
    if (!file) return error(c, 404, "not_found", "No such file at that revision.");
    return new Response(file.bytes, {
      status: 200,
      headers: {
        "content-type":
          file.kind === "text" ? "text/plain; charset=utf-8" : "application/octet-stream",
        "content-length": String(file.bytes.length),
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox; default-src 'none'",
        "cache-control": "private, no-store",
      },
    });
  });

  /** Undo or restore: `If-Match` and the write rate, as every other change. */
  const putBack = async (c: Ctx, to: number | "undo") => {
    const id = param(c, "id", idSchema);
    if (!id.success) return error(c, 404, "not_found", "No such draft.");
    const rev = ifMatch(c);
    if (rev === null) return error(c, 428, "precondition_required", "Send If-Match: <rev>.");
    if (!(await hitRateLimit(db, `skill-draft-write:${c.get("user").id}`, DRAFT_WRITE_RATE)))
      return error(c, 429, "rate_limited", "Too many changes. Wait a few minutes and try again.");
    const ctx = ctxOf(c);
    const result =
      to === "undo"
        ? await undoDraft(ctx, id.data, rev)
        : await restoreDraft(ctx, id.data, rev, to);
    if (!result.ok) return failure(c, result);
    c.header("ETag", `"${result.draft.rev}"`);
    return c.json({
      rev: result.draft.rev,
      restoredFrom: result.restoredFrom,
      draft: draftJson(result.draft, c.get("user").id),
    });
  };

  app.post("/:id/undo", (c) => putBack(c, "undo"));
  app.post("/:id/revisions/:rev/restore", (c) => {
    const rev = param(c, "rev", revSchema);
    return rev.success ? putBack(c, rev.data) : error(c, 404, "not_found", "No such revision.");
  });

  app.get("/:id/changes", async (c) => {
    const id = param(c, "id", idSchema);
    if (!id.success) return error(c, 404, "not_found", "No such draft.");
    const query = skillDraftChangesQuerySchema.safeParse(c.req.query());
    if (!query.success) return error(c, 400, "invalid_request", "Send ?team=<your active team>.");
    const ctx = ctxOf(c);
    if (query.data.team !== ctx.teamId)
      return c.json(
        {
          code: "team_mismatch",
          message: "Your active team changed in another tab. Reload to continue.",
          activeTeamId: ctx.teamId,
        },
        409,
      );
    const first = await withTeam(db, ctx.teamId, (tx) =>
      visibleDraft(tx, ctx.teamId, id.data, ctx.viewer),
    );
    if (!first) return error(c, 404, "not_found", "No such draft.");
    const { hub, timings } = deps.eventStream;
    const release = hub.acquireWorkspaceSlot(ctx.viewer.userId);
    if (!release)
      return c.json(
        { code: "too_many_streams", message: "Too many pages follow changes. Close a tab." },
        429,
      );
    const sessionId = c.get("sessionId");
    const body = createDraftChangeStream({
      userId: ctx.viewer.userId,
      draftId: id.data,
      hub,
      timings,
      onEnd: release,
      abortConnection: nodeResponseDestroyer(c.env),
      read: () =>
        withTeam(db, ctx.teamId, (tx) => readDraftChange(tx, ctx.teamId, id.data, ctx.viewer)),
      async revalidate() {
        const live = await db.execute<{ live: boolean }>(
          sql`SELECT EXISTS (SELECT 1 FROM sessions WHERE id = ${sessionId}
                              AND expires_at > now()) AS live`,
        );
        if (live.rows[0]?.live !== true) return false;
        const role = await getMembership(db, ctx.teamId, ctx.viewer.userId);
        // A changed role changes who may co-edit a shared draft: end, the client reconnects.
        return role === ctx.viewer.role && teamRoleAllows(role, "team.chat");
      },
    });
    return new Response(body, { status: 200, headers: SSE_HEADERS });
  });

  return app;
}
