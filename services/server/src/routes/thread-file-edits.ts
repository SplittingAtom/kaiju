import { Hono } from "hono";
import { sql, withTeam } from "@kaiju/db";
import {
  FILE_EDIT_PROPOSALS_MAX,
  FILE_EDIT_PROPOSALS_MAX_BYTES,
  fileEditProposedPayloadSchema,
  type FileEditProposal,
  type FileEditProposalsResponse,
  type ThreadFilesResponse,
} from "@kaiju/protocol";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { readAgentFiles } from "../threads/agent-files.js";
import { viewerProjectIds } from "../threads/references.js";
import { fileEntry } from "../workspace-files/browse.js";
import { findThread } from "../threads/repository.js";
import { uuidSchema } from "../threads/schemas.js";
import { invalidRequest, param } from "../http/request.js";

const NOT_FOUND = { code: "thread_not_found", message: "No thread with that id." };

/** Room in the listing for a proposal's own fields (`run_id`, `created_at`) beyond its payload. */
const LISTED_FIELDS_BYTES = 128;

/** The newest rows (given newest first) whose sizes fit the listing's byte budget; the newest always. */
function withinBudget<T extends { readonly bytes: number }>(rows: readonly T[]): T[] {
  const kept: T[] = [];
  let total = 0;
  for (const row of rows) {
    const next = total + Number(row.bytes) + LISTED_FIELDS_BYTES;
    if (kept.length > 0 && next > FILE_EDIT_PROPOSALS_MAX_BYTES) break;
    kept.push(row);
    total = next;
  }
  return kept;
}

const iso = (value: Date | string) =>
  (value instanceof Date ? value : new Date(value)).toISOString();

/**
 * `GET /v1/threads/{id}/file-edit-proposals` (KOBE-462, file-editor.ts, spec FE9): the thread's
 * `propose_file_edit` proposals as the server recorded them (`file.edit_proposed` run events),
 * oldest first, newest {@link FILE_EDIT_PROPOSALS_MAX}. Only the thread's owner: a proposal is
 * about their workspace, which only they can commit to; anyone else gets the same 404.
 *
 * KOBE-943: a proposal may be about 1 MiB, so the listing also keeps to
 * {@link FILE_EDIT_PROPOSALS_MAX_BYTES}: the sizes are read first, then only the payloads that fit
 * (the newest always), so neither the query nor the answer holds more than the budget.
 */
export function threadFileEditRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  app.use(requireTeam(deps));
  app.use(requireTeamPermission("team.chat"));

  app.get("/:id/file-edit-proposals", async (c) => {
    const id = param(c, "id", uuidSchema);
    if (!id.success) return invalidRequest(c);
    const teamId = c.get("team").id;
    const userId = c.get("user").id;
    const proposals = await withTeam(db, teamId, async (tx) => {
      const viewer = { teamId, userId, projectIds: await viewerProjectIds(tx, teamId, userId) };
      const found = await findThread(tx, viewer, id.data);
      if (found?.access !== "owner") return null;
      const sized = await tx.execute<{ run_id: string; seq: number; bytes: number }>(sql`
        SELECT n.run_id, n.seq, octet_length(e.payload::text) AS bytes
          FROM (SELECT e.run_id, e.seq, e.created_at FROM run_events e
                  JOIN runs r ON r.team_id = e.team_id AND r.id = e.run_id
                 WHERE e.team_id = ${teamId} AND r.team_id = ${teamId} AND r.thread_id = ${id.data}
                   AND e.type = 'file.edit_proposed'
                 ORDER BY e.created_at DESC, e.run_id DESC, e.seq DESC
                 LIMIT ${FILE_EDIT_PROPOSALS_MAX}) n
          JOIN run_events e ON e.team_id = ${teamId} AND e.run_id = n.run_id AND e.seq = n.seq
         ORDER BY n.created_at DESC, n.run_id DESC, n.seq DESC`);
      const kept = withinBudget(sized.rows);
      const omitted = sized.rows.length - kept.length;
      if (kept.length === 0) return { proposals: [], omitted };
      const res = await tx.execute<{
        run_id: string;
        payload: unknown;
        created_at: Date | string;
      }>(sql`
        SELECT e.run_id, e.payload, e.created_at FROM run_events e
         WHERE e.team_id = ${teamId}
           AND (e.run_id, e.seq) IN (${sql.join(
             kept.map((k) => sql`(${k.run_id}::uuid, ${k.seq}::bigint)`),
             sql`, `,
           )})
         ORDER BY e.created_at, e.run_id, e.seq`);
      const listed = res.rows.flatMap((row): FileEditProposal[] => {
        const payload = fileEditProposedPayloadSchema.safeParse(row.payload);
        return payload.success
          ? [{ ...payload.data, run_id: row.run_id, created_at: iso(row.created_at) }]
          : [];
      });
      return { proposals: listed, omitted };
    });
    if (proposals === null) return c.json(NOT_FOUND, 404);
    const body: FileEditProposalsResponse = {
      proposals: proposals.proposals,
      ...(proposals.omitted > 0 ? { omitted: proposals.omitted } : {}),
    };
    c.header("cache-control", "private, no-store");
    return c.json(body);
  });

  /**
   * `GET /v1/threads/{id}/files` (KOBE-488, contract thread-files.ts): the workspace files the
   * agent wrote in this thread that are still live in the owner's synced workspace, in order of
   * first appearance. Only the owner: a shared reader's file tab would read their own workspace,
   * so they get the same 404 as anyone else (and see the artifact badges only).
   */
  app.get("/:id/files", async (c) => {
    const id = param(c, "id", uuidSchema);
    if (!id.success) return invalidRequest(c);
    const teamId = c.get("team").id;
    const userId = c.get("user").id;
    const files = await withTeam(db, teamId, async (tx) => {
      const viewer = { teamId, userId, projectIds: await viewerProjectIds(tx, teamId, userId) };
      const found = await findThread(tx, viewer, id.data);
      if (found?.access !== "owner") return null;
      return readAgentFiles(tx, { teamId, userId }, id.data);
    });
    if (files === null) return c.json(NOT_FOUND, 404);
    const body: ThreadFilesResponse = { files: files.map(fileEntry) };
    c.header("cache-control", "private, no-store");
    return c.json(body);
  });

  return app;
}
