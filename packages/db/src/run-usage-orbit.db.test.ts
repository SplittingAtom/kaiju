import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDb } from "./client.js";
import { pgErrorOf } from "./pg-errors.js";
import { withTeam } from "./with-team.js";

/**
 * KOBE-1038 (Agent builder 5.15, 11 choice 9; AB-21): run_usage kind `orbit` (an Orbit eval
 * Job's calls: its eval id as the sandbox, no run) and the scenario suite columns of orbit_evals.
 */
const app = createDb(inject("appUrl"), { max: 2 });
const admin = new pg.Client({ connectionString: inject("adminUrl") });

beforeAll(async () => {
  await admin.connect();
});
afterAll(async () => {
  await admin.end();
  await app.close();
});

async function fixture(): Promise<{ teamId: string; userId: string }> {
  const teamId = randomUUID();
  const userId = randomUUID();
  await admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, 'T')`, [
    teamId,
    `orbit-${teamId.slice(0, 8)}`,
  ]);
  await admin.query(`INSERT INTO users (id, name, email) VALUES ($1, 'U', $2)`, [
    userId,
    `${userId}@orbit-usage.test`,
  ]);
  await admin.query(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member')`, [
    teamId,
    userId,
  ]);
  return { teamId, userId };
}

async function violation(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (err) {
    return pgErrorOf(err)?.constraint ?? pgErrorOf(err)?.code;
  }
  return undefined;
}

const usage = (
  f: { teamId: string; userId: string },
  sandboxId: string | null,
  runId: string | null,
) =>
  withTeam(app.db, f.teamId, (tx) =>
    tx.execute(sql`
      INSERT INTO run_usage (team_id, user_id, sandbox_id, run_id, kind, route, model, status,
                             usage_source, duration_ms, cost_usd)
      VALUES (${f.teamId}, ${f.userId}, ${sandboxId}, ${runId}, 'orbit', 'openai', 'p/m', 200,
              'reported', 10, 0.01)`),
  );

describe("run_usage kind orbit", () => {
  it("takes an eval Job's call (its eval id as the sandbox, no run) and refuses other shapes", async () => {
    const f = await fixture();
    expect(await violation(usage(f, randomUUID(), null))).toBeUndefined();
    expect(await violation(usage(f, null, null))).toBe("run_usage_kind_shape");
    expect(await violation(usage(f, randomUUID(), randomUUID()))).toBe("run_usage_kind_shape");
  });

  it("is billed to the member's own spend row", async () => {
    const f = await fixture();
    await usage(f, randomUUID(), null);
    const res = await admin.query<{ cost: string; eval: string }>(
      `SELECT cost_usd AS cost, eval_cost_usd AS eval FROM model_spend_daily
        WHERE team_id = $1 AND user_id = $2`,
      [f.teamId, f.userId],
    );
    expect(Number(res.rows[0]?.cost)).toBeCloseTo(0.01);
    expect(Number(res.rows[0]?.eval)).toBe(0);
  });
});

describe("orbit_evals scenario suite", () => {
  const insert = (
    f: { teamId: string; userId: string },
    ids: string[],
    scored: number | null,
    failed: number | null,
  ) =>
    withTeam(app.db, f.teamId, (tx) =>
      tx.execute(sql`
        INSERT INTO orbit_evals (team_id, agent_id, agent_scope, agent_slug, requested_by,
                                 draft_revision, definition, model, threshold, scenario_ids,
                                 scenario_scored, scenario_failures, estimate)
        VALUES (${f.teamId}, ${randomUUID()}, 'team', 'a', ${f.userId}, 1, '{}'::jsonb, 'p/m', 1,
                ${`{${ids.join(",")}}`}::uuid[], ${scored}, ${failed},
                '{"costUsd":0.1,"minutes":3}'::jsonb)`),
    );

  it("keeps the scored and failed counts within the frozen scenarios", async () => {
    const f = await fixture();
    const ids = [randomUUID(), randomUUID()];
    expect(await violation(insert(f, ids, 2, 1))).toBeUndefined();
    expect(await violation(insert(f, ids, 3, 0))).toBe("orbit_evals_scenarios");
    expect(await violation(insert(f, ids, 1, 2))).toBe("orbit_evals_scenarios");
    const many = Array.from({ length: 26 }, () => randomUUID());
    expect(await violation(insert(f, many, null, null))).toBe("orbit_evals_scenarios");
  });
});
