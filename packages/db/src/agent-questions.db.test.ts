import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, testServerUrl, type TestDatabase } from "./test-support/database.js";

/**
 * KOBE-1168 (migration 0337): an `agent_questions` row pairs its status with who resolved it,
 * names a deciding member only when the member resolved it, a reason only when declined, and
 * answers only when answered. One pending question per run. Checked as the owner (the checks are
 * what refuse, not RLS).
 */
let db: TestDatabase | undefined;
let admin: pg.Client;
const team = randomUUID();
const ann = randomUUID();
const thread = randomUUID();
let run = "";

beforeAll(async () => {
  db = await createTestDatabase(testServerUrl());
  admin = new pg.Client({ connectionString: db.adminUrl });
  await admin.connect();
  await admin.query(`INSERT INTO users (id, name, email) VALUES ($1, 'Ann', 'ann@q.test')`, [ann]);
  await admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, 'fin', 'Finance')`, [team]);
  await admin.query(
    `INSERT INTO threads (team_id, id, owner_user_id, title) VALUES ($1, $2, $3, 't')`,
    [team, thread, ann],
  );
  const res = await admin.query<{ id: string }>(
    `INSERT INTO runs (team_id, thread_id, trigger, status, started_at)
     VALUES ($1, $2, 'user', 'waiting_approval', now()) RETURNING id`,
    [team, thread],
  );
  run = res.rows[0]?.id ?? "";
});

afterAll(async () => {
  await admin?.end();
  await db?.drop();
});

type Row = {
  status: string;
  by?: string | null;
  decided?: string | null;
  reason?: string | null;
  answers?: object | null;
};

const insert = (r: Row) =>
  admin.query(
    `INSERT INTO agent_questions (team_id, run_id, thread_id, user_id, tool_call_id, request,
       status, answered_by, decided_by, reason, answers, expires_at, answered_at)
     VALUES ($1, $2, $3, $4, $5, '{"questions":[]}', $6, $7, $8, $9, $10, now() + interval '30 minutes',
       CASE WHEN $6 = 'pending' THEN NULL ELSE now() END)`,
    [
      team,
      run,
      thread,
      ann,
      `tc-${randomUUID()}`,
      r.status,
      r.by ?? null,
      r.decided ?? null,
      r.reason ?? null,
      r.answers === undefined || r.answers === null ? null : JSON.stringify(r.answers),
    ],
  );

describe("agent_questions checks (KOBE-1168)", () => {
  it("accepts each status with who resolves it", async () => {
    await insert({
      status: "answered",
      by: "member",
      decided: ann,
      answers: { a: { value: true } },
    });
    await insert({ status: "skipped", by: "member", decided: ann });
    await insert({ status: "replied", by: "member", decided: ann });
    await insert({ status: "timed_out", by: "timeout" });
    await insert({ status: "declined", by: "kaiju", reason: "busy" });
    await insert({ status: "cancelled", by: "run_ended" });
  });

  it.each<[string, Row, string]>([
    [
      "a pending row with decided_by",
      { status: "pending", decided: ann },
      "agent_questions_decided_by",
    ],
    ["an answer by kaiju", { status: "answered", by: "kaiju" }, "agent_questions_resolved_by"],
    [
      "a timeout by the member",
      { status: "timed_out", by: "member", decided: ann },
      "agent_questions_resolved_by",
    ],
    ["a cancel by timeout", { status: "cancelled", by: "timeout" }, "agent_questions_resolved_by"],
    [
      "a member answer without decided_by",
      { status: "skipped", by: "member" },
      "agent_questions_decided_by",
    ],
    [
      "decided_by on a timeout",
      { status: "timed_out", by: "timeout", decided: ann },
      "agent_questions_decided_by",
    ],
    ["declined without a reason", { status: "declined", by: "kaiju" }, "agent_questions_reason"],
    [
      "a reason off declined",
      { status: "timed_out", by: "timeout", reason: "limit" },
      "agent_questions_reason",
    ],
    [
      "answers on a skip",
      { status: "skipped", by: "member", decided: ann, answers: {} },
      "agent_questions_answers",
    ],
  ])("refuses %s", async (_what, row, constraint) => {
    await expect(insert(row)).rejects.toMatchObject({ code: "23514", constraint });
  });

  it("holds one pending question per run", async () => {
    await insert({ status: "pending" });
    await expect(insert({ status: "pending" })).rejects.toMatchObject({
      code: "23505",
      constraint: "agent_questions_one_pending_uq",
    });
  });
});
