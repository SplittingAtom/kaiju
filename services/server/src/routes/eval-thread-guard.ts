import type { Context } from "hono";
import { sql, withTeam, type KaijuTx } from "@kaiju/db";
import { createMiddleware } from "hono/factory";
import type { TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";

// Skill eval threads (KOBE-325) are run by the eval runner only: no member sends a message,
// steers, retries, cancels, forks, shares, moves or edits one (the eval would no longer measure
// the skill). Reading stays as for any thread of its owner.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REFUSAL = {
  code: "skill_eval_thread",
  message: "This is a skill eval's thread: the eval runs it. Start a new chat instead.",
} as const;

/** The `:id` thread's flags as the guard read them (KOBE-1154), for the request's later checks. */
export interface GuardedThread {
  readonly id: string;
  readonly skillEval: boolean;
  readonly skillTest: boolean;
  readonly skillDraftId: string | null;
  readonly ownerUserId: string;
}

/**
 * Per request: the `:id` thread's flags as read in the active team (null: no such thread there),
 * so neither the guard nor a later check reads them again.
 */
const guarded = new WeakMap<
  Request,
  { readonly id: string; readonly teamId: string; readonly row: GuardedThread | null }
>();

/**
 * The `threadId` thread's flags as this request's guard read them, in the active team; undefined
 * when the guard read none (another thread, a GET, or no such thread in the team).
 */
export function guardedThreadOf(req: Request, threadId: string): GuardedThread | undefined {
  const found = guarded.get(req);
  return found?.id === threadId.toLowerCase() ? (found.row ?? undefined) : undefined;
}

type FlagsRow = {
  skill_eval: boolean;
  skill_test: boolean;
  skill_draft_id: string | null;
  owner_user_id: string;
};

async function readThreadFlags(tx: KaijuTx, teamId: string, id: string) {
  const res = await tx.execute<FlagsRow>(
    sql`SELECT skill_eval, skill_test, skill_draft_id, owner_user_id FROM threads
         WHERE team_id = ${teamId} AND id = ${id}`,
  );
  const row = res.rows[0];
  return {
    id: id.toLowerCase(),
    row:
      row === undefined
        ? null
        : {
            id: id.toLowerCase(),
            skillEval: row.skill_eval,
            skillTest: row.skill_test,
            skillDraftId: row.skill_draft_id,
            ownerUserId: row.owner_user_id,
          },
  };
}

/**
 * For `requireTeam`'s `alongside` on `/:id/*` thread routes (KOBE-1154): the guard's read of the
 * `:id` thread's flags, in the membership check's transaction, for a write only.
 */
export async function readGuardFlagsAlongside(
  c: Context,
  tx: KaijuTx,
  teamId: string,
): Promise<void> {
  if (c.req.method === "GET" || c.req.method === "HEAD") return;
  const id = c.req.param("id");
  if (!id || !UUID.test(id)) return;
  guarded.set(c.req.raw, { ...(await readThreadFlags(tx, teamId, id)), teamId });
}

/** Refuses every write to the `:id` thread (or the `:id` run's thread) when it is an eval's. */
export function refuseEvalThreadWrites(deps: ServerDeps, idIs: "thread" | "run") {
  return createMiddleware<{ Variables: TeamVariables }>(async (c, next) => {
    if (c.req.method === "GET" || c.req.method === "HEAD") return next();
    const id = c.req.param("id");
    const team = c.get("team");
    if (!id || !UUID.test(id) || !team) return next();
    if (idIs === "thread") {
      // KOBE-1154: the test-chat flags in the same read, for a send's draft check, and the read
      // itself done already when `requireTeam` read it alongside the membership.
      const known = guarded.get(c.req.raw);
      const read =
        known !== undefined && known.id === id.toLowerCase() && known.teamId === team.id
          ? known
          : await withTeam(deps.database.db, team.id, (tx) => readThreadFlags(tx, team.id, id));
      guarded.set(c.req.raw, { ...read, teamId: team.id });
      if (read.row?.skillEval === true) return c.json(REFUSAL, 409);
      return next();
    }
    const res = await withTeam(deps.database.db, team.id, (tx) =>
      tx.execute<{ skill_eval: boolean }>(
        sql`SELECT t.skill_eval FROM runs r
              JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
             WHERE r.team_id = ${team.id} AND r.id = ${id} AND t.team_id = ${team.id}`,
      ),
    );
    if (res.rows[0]?.skill_eval === true) return c.json(REFUSAL, 409);
    return next();
  });
}
