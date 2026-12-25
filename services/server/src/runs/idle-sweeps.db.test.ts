import pg from "pg";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, sql, withTeam, type KaijuDatabase } from "@kaiju/db";
import { createTestDatabase, testServerUrl, type TestDatabase } from "@kaiju/db/testing";
import type { SandboxBus } from "../sandbox-wire/bus.js";
import { WIRE_DEFAULTS } from "../sandbox-wire/constants.js";
import { sweepOnce } from "../sandbox-wire/sweeper.js";
import { waitForAppSessionsToClose } from "../testing/app-sessions.js";
import { sweepRuns, type SweepTuning } from "./sweeper.js";

/**
 * KOBE-1089 (perf P10): the run sweep and the sandbox sweep visit every Workspace on every replica;
 * an idle Workspace costs one cheap check, and work is still found.
 */
let database: TestDatabase;
let admin: pg.Client;

const log = pino({ level: "silent" });
const TUNING: SweepTuning = {
  startDeadlineMs: 60_000,
  compactionDeadlineMs: 60_000,
  progressDeadlineMs: 60_000,
  stallMs: 60_000,
  stopResendMs: 60_000,
};
const bus = { notifyInTx: () => Promise.resolve() } as unknown as SandboxBus;

interface World {
  readonly team: string;
  readonly user: string;
  readonly thread: string;
}

async function world(): Promise<World> {
  const { rows } = await admin.query<World>(`
    WITH t AS (INSERT INTO teams (id, slug, name)
                 VALUES (gen_random_uuid(), 'sweep-' || left(md5(random()::text), 12), 'Sweep') RETURNING id),
         u AS (INSERT INTO users (id, name, email)
                 VALUES (gen_random_uuid(), 'Owner', gen_random_uuid() || '@sweeps.test') RETURNING id),
         m AS (INSERT INTO team_members (team_id, user_id, role)
                 SELECT t.id, u.id, 'member' FROM t, u RETURNING team_id, user_id),
         th AS (INSERT INTO threads (team_id, id, owner_user_id, title)
                 SELECT team_id, gen_random_uuid(), user_id, 'sweep' FROM m RETURNING team_id, id, owner_user_id)
    SELECT team_id AS team, owner_user_id AS "user", id AS thread FROM th`);
  const w = rows[0];
  if (!w) throw new Error("seed failed");
  // A finished run: history, but nothing for a sweep.
  await admin.query(
    `INSERT INTO runs (team_id, id, thread_id, trigger, status, started_at, ended_at)
     VALUES ($1, gen_random_uuid(), $2, 'user', 'completed', now() - interval '1 hour', now() - interval '1 hour')`,
    [w.team, w.thread],
  );
  return w;
}

interface Sent {
  readonly text: string;
  readonly values: readonly unknown[];
}

/** A database on its own pool that records every statement and its parameters. */
function logged(): { db: KaijuDatabase; sent: Sent[] } {
  const db = createDb(database.appUrl, { max: 1 });
  const sent: Sent[] = [];
  db.pool.on("connect", (client) => {
    const query = client.query.bind(client) as (...args: unknown[]) => unknown;
    (client as unknown as { query: (...args: unknown[]) => unknown }).query = (...args) => {
      const first = args[0] as string | { text?: string; values?: unknown[] } | undefined;
      const text = typeof first === "string" ? first : (first?.text ?? "");
      const values =
        (typeof first === "object" ? first?.values : undefined) ??
        (Array.isArray(args[1]) ? (args[1] as unknown[]) : []);
      sent.push({ text, values });
      return query(...args);
    };
  });
  return { db, sent };
}

const SWEEP_TABLES =
  /\b(FROM|UPDATE|INTO)\s+(runs|thread_app_results|sandbox_commands|sandbox_run_leases)\b/i;

/** The statements on the swept tables one sweep sent for this team. */
const sweepStatements = (sent: readonly Sent[], team: string) =>
  sent.filter((s) => s.values.includes(team) && SWEEP_TABLES.test(s.text)).map((s) => s.text);

beforeAll(async () => {
  database = await createTestDatabase(testServerUrl());
  admin = new pg.Client({ connectionString: database.adminUrl });
  await admin.connect();
}, 120_000);

afterAll(async () => {
  await admin?.end();
  await waitForAppSessionsToClose(database.appRole);
  await database?.drop();
});

async function runSweep() {
  const { db, sent } = logged();
  try {
    return { result: await sweepRuns(db.db, TUNING, log), sent };
  } finally {
    await db.close();
  }
}

async function wireSweep() {
  const { db, sent } = logged();
  try {
    return { result: await sweepOnce(db.db, bus, WIRE_DEFAULTS, log), sent };
  } finally {
    await db.close();
  }
}

describe("the run sweep (KOBE-1089: one cheap check for an idle Workspace)", () => {
  it("an idle Workspace costs one statement, not the five finding queries", async () => {
    const idle = await world();
    const { sent } = await runSweep();
    const statements = sweepStatements(sent, idle.team);
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(/EXISTS/);
  });

  it("a stalled queue is still found", async () => {
    const w = await world();
    await admin.query(
      `INSERT INTO runs (team_id, id, thread_id, trigger, status, created_at)
       VALUES ($1, gen_random_uuid(), $2, 'user', 'queued', now() - interval '10 minutes')`,
      [w.team, w.thread],
    );
    const { result } = await runSweep();
    expect(result.stalledThreads).toContainEqual({ teamId: w.team, threadId: w.thread });
  });

  it("an unanswered stop is still found", async () => {
    const w = await world();
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO runs (team_id, id, thread_id, trigger, status, started_at, stop_mode, stop_requested_at)
       VALUES ($1, gen_random_uuid(), $2, 'user', 'running', now() - interval '10 minutes', 'abort',
               now() - interval '5 minutes') RETURNING id`,
      [w.team, w.thread],
    );
    const { result } = await runSweep();
    expect(result.pendingStops.map((s) => s.runId)).toContain(rows[0]?.id);
  });

  it("checks live runs through a partial index, not the team's whole run history", async () => {
    const w = await world();
    const app = createDb(database.appUrl, { max: 1 });
    try {
      const plan = await withTeam(app.db, w.team, async (tx) => {
        await tx.execute(sql`SET LOCAL enable_seqscan = off`);
        const res = await tx.execute<{ "QUERY PLAN": string }>(sql`
          EXPLAIN SELECT 1 FROM runs WHERE team_id = ${w.team}
             AND status IN ('queued', 'running', 'waiting_approval') LIMIT 1`);
        return res.rows.map((r) => r["QUERY PLAN"]).join("\n");
      });
      expect(plan).toContain("runs_live_idx");
    } finally {
      await app.close();
    }
  });
});

describe("the sandbox sweep (KOBE-1089: one cheap check for an idle Workspace)", () => {
  it("an idle Workspace costs one statement, not the expiry, the deletes and the lease query", async () => {
    const idle = await world();
    const { sent } = await wireSweep();
    const statements = sweepStatements(sent, idle.team);
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(/EXISTS/);
  });

  it("a command past its deadline is still failed", async () => {
    const w = await world();
    await admin.query(
      `INSERT INTO sandbox_commands
         (team_id, user_id, thread_id, kind, frame, requester_replica, expires_at)
       VALUES ($1, $2, $3, 'thread.context', '{}'::jsonb, 'gone-replica', now() - interval '1 minute')`,
      [w.team, w.user, w.thread],
    );
    const { result, sent } = await wireSweep();
    expect(result.expired).toBeGreaterThanOrEqual(1);
    expect(sweepStatements(sent, w.team).some((t) => /UPDATE sandbox_commands/i.test(t))).toBe(
      true,
    );
  });

  it("a Workspace with a run lease still gets the lost-run query", async () => {
    const w = await world();
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO runs (team_id, id, thread_id, trigger, status, started_at)
       VALUES ($1, gen_random_uuid(), $2, 'user', 'running', now()) RETURNING id`,
      [w.team, w.thread],
    );
    await admin.query(
      `INSERT INTO sandbox_run_leases (team_id, run_id, user_id, thread_id, sandbox_id)
       VALUES ($1, $2, $3, $4, gen_random_uuid())`,
      [w.team, rows[0]?.id, w.user, w.thread],
    );
    const { sent } = await wireSweep();
    expect(sweepStatements(sent, w.team).some((t) => /FROM sandbox_run_leases l/i.test(t))).toBe(
      true,
    );
  });
});
