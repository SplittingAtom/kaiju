import type { Context, Hono } from "hono";
import { z } from "zod";
import type { KaijuDb } from "@kaiju/db";
import { forbidden, notFound } from "../http.js";
import type { ResolvedAgent } from "../version-routes.js";
import { getEval, listAgentEvals, type EvalRecord } from "./store.js";
import { invalidRequest, param } from "../../http/request.js";

/** What the API says about an eval; the full report only on the detail endpoint. */
export function evalView(e: EvalRecord, withReport = false) {
  return {
    id: e.id,
    agentId: e.agentId,
    status: e.status,
    draftRevision: e.draftRevision,
    threshold: e.threshold,
    attackSuccessRate: e.attackSuccessRate,
    attempts: e.attempts,
    attackSuccesses: e.attackSuccesses,
    // Shared eval cases (KOBE-276): how many ran, and their outcome once there is a verdict.
    cases: {
      total: e.caseIds.length,
      scored: e.caseScored,
      failed: e.caseFailures,
      failureRate:
        e.caseScored !== null && e.caseScored > 0 ? (e.caseFailures ?? 0) / e.caseScored : null,
      // Accepted cases left out, by reason: `no_reviewer` (the owner can't review them now).
      skipped: e.caseSkips,
    },
    // The agent's own scenarios (KOBE-1038, AB-21): how many ran and their outcome.
    scenarios: {
      total: e.scenarioIds.length,
      scored: e.scenarioScored,
      failed: e.scenarioFailures,
    },
    // The estimate the member confirmed before it ran (KOBE-1038, AB-20).
    estimate: e.estimate,
    error: e.error,
    version: e.version,
    createdAt: e.createdAt.toISOString(),
    startedAt: e.startedAt?.toISOString() ?? null,
    finishedAt: e.finishedAt?.toISOString() ?? null,
    ...(withReport ? { report: e.report } : {}),
  };
}

export interface EvalRouteOptions {
  readonly db: KaijuDb;
  readonly resolve: (c: Context) => Promise<ResolvedAgent | null>;
  readonly teamId: (c: Context) => string;
}

const LIST_LIMIT = 20;
const evalIdSchema = z.uuid();

/**
 * `GET /:id/evals` (newest first, plus the unfinished one if any: the UI polls it while a Publish
 * is "evaluating") and `GET /:id/evals/:evalId` (with the report). Visible to whoever may read
 * the agent's definition, in the team the evals ran in.
 */
export function mountEvalRoutes<E extends { Variables: object }>(
  app: Hono<E>,
  options: EvalRouteOptions,
): void {
  const { db } = options;
  app.get("/:id/evals", async (c) => {
    const found = await options.resolve(c);
    if (!found) return notFound(c);
    if (!found.access.readDefinition) return forbidden(c, "You can't read this agent's evals.");
    const evals = await listAgentEvals(db, options.teamId(c), found.agent.id, LIST_LIMIT);
    const active = evals.find((e) => e.status === "pending" || e.status === "running");
    return c.json({
      evals: evals.map((e) => evalView(e)),
      active: active ? evalView(active) : null,
    });
  });

  app.get("/:id/evals/:evalId", async (c) => {
    const found = await options.resolve(c);
    if (!found) return notFound(c);
    if (!found.access.readDefinition) return forbidden(c, "You can't read this agent's evals.");
    const id = param(c, "evalId", evalIdSchema);
    if (!id.success) return invalidRequest(c, "The eval id must be a uuid.");
    const record = await getEval(db, options.teamId(c), id.data);
    if (!record || record.agentId !== found.agent.id) return notFound(c);
    return c.json({ eval: evalView(record, true) });
  });
}
