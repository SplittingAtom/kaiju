import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import {
  steerBodySchema,
  submitMessageBodySchema,
  updateQueuedBodySchema,
  type ActorContext,
} from "@kaiju/protocol";
import { requestStartedAt } from "@kaiju/telemetry";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import {
  guardedThreadOf,
  readGuardFlagsAlongside,
  refuseEvalThreadWrites,
} from "./eval-thread-guard.js";
import { RunError } from "../runs/errors.js";
import { sendSteps } from "../metrics/send-steps.js";
import { queueOrderBodySchema } from "../runs/queue-order.js";
import { uuidSchema } from "../threads/schemas.js";
import { prepareTestChat } from "../skills/drafts/test-chat.js";
import { actorOf } from "../authz/actor.js";
import { invalidRequest, param, parseBody } from "../http/request.js";
import { OPERATION_LIMITS, admitOperation, rateLimited } from "../operation-limits.js";

function idParam(c: Context): string | undefined {
  const parsed = param(c, "id", uuidSchema);
  return parsed.success ? parsed.data : undefined;
}

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T | undefined> {
  return parseBody(c, schema);
}

/** Runs an orchestrator call; its `RunError`s become `{code, message}` with their status. */
async function answer(c: Context, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof RunError) {
      return c.json({ code: err.code, message: err.message }, err.status as 400);
    }
    throw err;
  }
}

/** Client-supplied key making `POST …/messages` safe to repeat (unique per thread). */
export const IDEMPOTENCY_HEADER = "idempotency-key";
export const idempotencyKeySchema = z.string().regex(/^[\x21-\x7e]{1,128}$/);

/**
 * The thread's runs plus what holds its queue, so Retry and Resume survive a reload: the
 * interrupted run it waits on (D14), and whether a Stop paused it (KOBE-26).
 */
async function threadRuns(deps: ServerDeps, actor: ActorContext, threadId: string) {
  return {
    runs: await deps.runs.listThreadRuns(actor, threadId),
    interrupted_run: await deps.runs.latestInterruptedRun(actor, threadId),
    queue_paused: await deps.runs.queuePaused(actor, threadId),
  };
}

/**
 * A message or Retry the member asks for counts against their run limit (KOBE-813), across
 * conversations and Workspaces. Runs the server starts (schedules, skill evals) never pass here.
 */
async function runLimitRefusal(deps: ServerDeps, c: Context): Promise<Response | undefined> {
  const limit = OPERATION_LIMITS.runSubmit;
  const verdict = await admitOperation(deps.database.db, limit, actorOf(c).user_id);
  return verdict.allowed ? undefined : rateLimited(c, limit, verdict);
}

function scoped(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  app.use(requireTeam(deps));
  app.use(requireTeamPermission("team.chat"));
  return app;
}

/**
 * Messages and the thread's run queue (spec §6.1 `POST /v1/threads/{id}/messages`, D17), mounted
 * under `/v1/threads`. Team-scoped like the Thread API; only the thread's owner posts (D23: a
 * project reader is read-only).
 */
export function threadRunRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  // KOBE-1154: the eval guard's (and a send's test-chat) read of the thread in the membership
  // check's transaction: one transaction less per write. Then as `scoped`.
  app.use("/:id/*", requireTeam(deps, { alongside: readGuardFlagsAlongside }));
  app.use(requireTeam(deps));
  app.use(requireTeamPermission("team.chat"));
  app.use("/:id/*", refuseEvalThreadWrites(deps, "thread"));

  app.post("/:id/messages", async (c) => {
    // KOBE-1085: each step's time, from the request's arrival when the metrics middleware saw it.
    const arrived = requestStartedAt(c.req.raw);
    const steps = sendSteps(arrived);
    if (arrived !== undefined) steps.mark("auth");
    const id = idParam(c);
    const parsed = await body(c, submitMessageBodySchema);
    if (!id || !parsed) return invalidRequest(c, "Give content (and parent_entry_id, file_ids).");
    const rawKey = c.req.header(IDEMPOTENCY_HEADER);
    const key = rawKey === undefined ? undefined : idempotencyKeySchema.safeParse(rawKey);
    if (key && !key.success) {
      return invalidRequest(c, "Idempotency-Key must be 1–128 visible ASCII characters.");
    }
    const options = key?.success ? { clientKey: key.data } : {};
    const limited = await runLimitRefusal(deps, c);
    if (limited) return limited;
    // A Workbench test chat (KOBE-323): its draft is scanned and stored before the message counts.
    const actor = actorOf(c);
    const refused = await prepareTestChat(
      { db: deps.database.db, blobs: deps.blobs },
      { teamId: actor.team_id, userId: actor.user_id, role: c.get("team").role },
      id,
      guardedThreadOf(c.req.raw, id),
    );
    if (refused) return c.json({ code: refused.code, message: refused.message }, refused.status);
    steps.mark("gate");
    return answer(c, async () => {
      const result = await deps.runs.submitMessage(
        actorOf(c),
        { ...parsed, thread_id: id, trigger: "user" },
        { ...options, steps },
      );
      const res = c.json(result, 201);
      steps.mark("reply");
      return res;
    });
  });

  app.get("/:id/runs", async (c) => {
    const id = idParam(c);
    if (!id) return invalidRequest(c);
    return answer(c, async () => c.json(await threadRuns(deps, actorOf(c), id)));
  });

  app.post("/:id/queue/resume", async (c) => {
    const id = idParam(c);
    if (!id) return invalidRequest(c);
    return answer(c, async () => {
      await deps.runs.resumeQueue(actorOf(c), id);
      return c.json(await threadRuns(deps, actorOf(c), id));
    });
  });

  app.post("/:id/queue/pause", async (c) => {
    const id = idParam(c);
    if (!id) return invalidRequest(c);
    return answer(c, async () => {
      await deps.runs.pauseQueue(actorOf(c), id);
      return c.json(await threadRuns(deps, actorOf(c), id));
    });
  });

  app.post("/:id/queue/order", async (c) => {
    const id = idParam(c);
    const parsed = await body(c, queueOrderBodySchema);
    if (!id || !parsed) return invalidRequest(c, "Give run_ids: every queued run once, in order.");
    return answer(c, async () => {
      await deps.runs.reorderQueue(actorOf(c), id, parsed.run_ids);
      return c.json(await threadRuns(deps, actorOf(c), id));
    });
  });

  return app;
}

/**
 * Runs (spec §6.1 `/v1/runs/{id}/steer|cancel|retry`, D14, D17): status, edit a queued message,
 * Steer, Stop (also deletes a queued message) and Retry. Mounted under `/v1/runs` next to the event
 * stream (`run-events.ts`).
 */
export function runRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = scoped(deps);
  app.use("/:id", refuseEvalThreadWrites(deps, "run"));
  app.use("/:id/*", refuseEvalThreadWrites(deps, "run"));

  app.get("/:id", async (c) => {
    const id = idParam(c);
    if (!id) return invalidRequest(c);
    return answer(c, async () => c.json(await deps.runs.getRun(actorOf(c), id)));
  });

  app.patch("/:id", async (c) => {
    const id = idParam(c);
    const parsed = await body(c, updateQueuedBodySchema);
    if (!id || !parsed) return invalidRequest(c, "Give the new content.");
    return answer(c, async () => c.json(await deps.runs.updateQueued(actorOf(c), id, parsed)));
  });

  app.post("/:id/steer", async (c) => {
    const id = idParam(c);
    const parsed = await body(c, steerBodySchema);
    if (!id || !parsed) return invalidRequest(c, "Give content.");
    return answer(c, async () => c.json(await deps.runs.steer(actorOf(c), id, parsed)));
  });

  app.post("/:id/cancel", async (c) => {
    const id = idParam(c);
    if (!id) return invalidRequest(c);
    return answer(c, async () => c.json(await deps.runs.cancel(actorOf(c), id)));
  });

  app.post("/:id/retry", async (c) => {
    const id = idParam(c);
    if (!id) return invalidRequest(c);
    const limited = await runLimitRefusal(deps, c);
    if (limited) return limited;
    return answer(c, async () => c.json(await deps.runs.retry(actorOf(c), id), 201));
  });

  return app;
}
