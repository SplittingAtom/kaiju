import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { approvalResolutionBodySchema, approveAllBodySchema } from "@kaiju/protocol";
import { ApprovalError } from "../approvals/index.js";
import { compareSharedFile } from "../approvals/shared-file-comparison.js";
import { approvalListQuerySchema } from "../approvals/view.js";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { uuidSchema } from "../threads/schemas.js";
import { actorOf } from "../authz/actor.js";
import { invalidRequest, param, parseBody } from "../http/request.js";

const fileIndex = z
  .string()
  .regex(/^\d{1,3}$/)
  .transform(Number);

async function answer(c: Context, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ApprovalError) {
      return c.json({ code: err.code, message: err.message }, err.status);
    }
    throw err;
  }
}

/**
 * Approvals (spec §6.1 `POST /v1/approvals/{id}`, D29; KOBE-37), team-scoped. Only the run's user
 * sees and decides their approvals; another member's id answers 404.
 *
 * - `GET /v1/approvals?status=&run_id=` — your approvals in the active team, newest first (≤ 100).
 * - `GET /v1/approvals/{id}` — one approval with its full input (the card's details).
 * - `GET /v1/approvals/{id}/remember` — what the card may offer for it (KOBE-289): the remember
 *   scopes the team's limits allow with the expiry each would get, the exact-action pattern, and
 *   whether "Approve all waiting" is offered for its run.
 * - `GET /v1/approvals/{id}/files/{index}` — one file of a shared files approval before and after
 *   (KOBE-1211).
 * - `POST /v1/approvals/{id}` `{decision: allow|deny, remember?: {tool_glob, scope, exact?}}` —
 *   decide a pending approval; answers the decided approval.
 * - `POST /v1/approvals/approve-all` `{run_id, approval_ids}` — allow every listed pending
 *   approval of one run, each signed and audited on its own (KOBE-289); answers them.
 */
export function approvalRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  app.use(requireTeam(deps));
  app.use(requireTeamPermission("team.chat"));

  app.get("/", async (c) => {
    const query = approvalListQuerySchema.safeParse(c.req.query());
    if (!query.success) return invalidRequest(c, "Filter by status and run_id only.");
    return answer(c, async () =>
      c.json({
        approvals: await deps.approvals.list(actorOf(c), {
          ...(query.data.status === undefined ? {} : { status: query.data.status }),
          ...(query.data.run_id === undefined ? {} : { runId: query.data.run_id }),
        }),
      }),
    );
  });

  app.get("/:id/remember", async (c) => {
    const id = param(c, "id", uuidSchema);
    if (!id.success) return invalidRequest(c);
    return answer(c, async () => c.json(await deps.approvals.rememberOptions(actorOf(c), id.data)));
  });

  app.post("/approve-all", async (c) => {
    const body = await parseBody(c, approveAllBodySchema);
    if (!body) return invalidRequest(c, "Give run_id and 2 to 100 approval_ids of that run.");
    return answer(c, async () =>
      c.json({ approvals: await deps.approvals.approveAll(actorOf(c), body) }),
    );
  });

  app.get("/:id/files/:index", async (c) => {
    const id = param(c, "id", uuidSchema);
    const index = param(c, "index", fileIndex);
    if (!id.success || !index.success) return invalidRequest(c);
    const { team_id: teamId, user_id: userId } = actorOf(c);
    const files = { db: deps.database.db, blobs: deps.blobs };
    const file = await compareSharedFile(files, { teamId, userId }, id.data, index.data);
    if (file) return c.json(file);
    return c.json(
      { code: "approval_not_found", message: "There is no such file to compare." },
      404,
    );
  });

  app.get("/:id", async (c) => {
    const id = param(c, "id", uuidSchema);
    if (!id.success) return invalidRequest(c);
    return answer(c, async () => c.json(await deps.approvals.get(actorOf(c), id.data)));
  });

  app.post("/:id", async (c) => {
    const id = param(c, "id", uuidSchema);
    const body = await parseBody(c, approvalResolutionBodySchema);
    if (!id.success || !body) {
      return invalidRequest(c, "Give decision (allow or deny) and optionally remember.");
    }
    return answer(c, async () => c.json(await deps.approvals.decide(actorOf(c), id.data, body)));
  });

  return app;
}
