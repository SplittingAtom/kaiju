import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ASK_USER_PER_RUN_MAX,
  ASK_USER_UNANSWERED_IN_A_ROW_MAX,
  askUserInputSchema,
  type AskUserInput,
} from "@kaiju/protocol";
import { createDb, type KaijuDatabase } from "@kaiju/db";
import { createTestDatabase, testServerUrl, type TestDatabase } from "@kaiju/db/testing";
import type { ServerToSandboxFrame } from "@kaiju/protocol/sandbox-wire";
import { waitFor } from "@kaiju/protocol/testing";
import { runWithAuditContext } from "../audit/context.js";
import { withAppendTx } from "../event-stream/append.js";
import { cancelledEvent } from "../runs/lifecycle.js";
import { applyTransition, lockRunRow, lockThreadRow } from "../runs/store.js";
import { askPollSpec } from "../sandbox-wire/ask-user.js";
import type { GatePassed } from "../sandbox-wire/gated-frame.js";
import { waitForAppSessionsToClose } from "../testing/app-sessions.js";
import {
  AgentQuestionError,
  answerQuestion,
  cancelQuestionOfCall,
  createQuestion,
  pollQuestion,
  replyInThreadInTx,
  type QuestionAnswer,
  type QuestionCaller,
} from "./service.js";
import { storeAgentQuestionWaitMinutes, readAgentQuestionWaitMinutes } from "./settings.js";
import { sweepStrandedQuestions } from "./sweep.js";
import { QuestionWaiters } from "./waiters.js";

/**
 * KOBE-1169 (AU-B; docs/specs/ask-user.md §13 ac-1..ac-6): agent questions against Postgres: the
 * idempotent create and the run waiting, who may answer, the AU-8 / AU-9 limits, unattended runs,
 * the run's end, timeouts and the stranded sweep, the audit (status and counts only), and a typed
 * reply (AU-4).
 */
let database: TestDatabase;
let kaiju: KaijuDatabase;
let admin: pg.Client;

beforeAll(async () => {
  database = await createTestDatabase(testServerUrl());
  admin = new pg.Client({ connectionString: database.adminUrl });
  await admin.connect();
  kaiju = createDb(database.appUrl, { max: 4 });
}, 120_000);

afterAll(async () => {
  await kaiju?.close();
  await admin?.end();
  await waitForAppSessionsToClose(database.appRole);
  await database?.drop();
});

interface World {
  readonly team: string;
  readonly user: string;
  readonly other: string;
  readonly thread: string;
  readonly run: string;
}

async function world(
  opts: { trigger?: "user" | "schedule"; skillEval?: boolean; mode?: string } = {},
): Promise<World> {
  const { rows } = await admin.query<{ team: string; user: string; other: string }>(`
    WITH t AS (INSERT INTO teams (id, slug, name)
                 VALUES (gen_random_uuid(), 'ask-' || left(md5(random()::text), 12), 'Ask') RETURNING id),
         u AS (INSERT INTO users (id, name, email)
                 VALUES (gen_random_uuid(), 'Owner', gen_random_uuid() || '@ask.test') RETURNING id),
         o AS (INSERT INTO users (id, name, email)
                 VALUES (gen_random_uuid(), 'Other', gen_random_uuid() || '@ask.test') RETURNING id),
         m AS (INSERT INTO team_members (team_id, user_id, role)
                 SELECT t.id, u.id, 'member'::team_role FROM t, u UNION ALL
                 SELECT t.id, o.id, 'member'::team_role FROM t, o RETURNING team_id)
    SELECT t.id AS team, u.id AS "user", o.id AS other FROM t, u, o`);
  const w = rows[0];
  if (!w) throw new Error("seed failed");
  const thread = await admin.query<{ id: string }>(
    `INSERT INTO threads (team_id, id, owner_user_id, title, status, skill_eval)
     VALUES ($1, gen_random_uuid(), $2, 'ask', 'running', $3) RETURNING id`,
    [w.team, w.user, opts.skillEval === true],
  );
  const threadId = thread.rows[0]?.id as string;
  const run = await admin.query<{ id: string }>(
    `INSERT INTO runs (team_id, id, thread_id, trigger, status, approval_mode, started_at)
     VALUES ($1, gen_random_uuid(), $2, $3, 'running', $4, now()) RETURNING id`,
    [w.team, threadId, opts.trigger ?? "user", opts.mode ?? "ask-on-write"],
  );
  return { ...w, thread: threadId, run: run.rows[0]?.id as string };
}

const caller = (w: World, toolCallId: string): QuestionCaller => ({
  teamId: w.team,
  userId: w.user,
  runId: w.run,
  threadId: w.thread,
  toolCallId,
});

const input = (over: Partial<AskUserInput["questions"][number]> = {}): AskUserInput =>
  askUserInputSchema.parse({
    questions: [
      {
        id: "region",
        prompt: "Which region?",
        kind: "single",
        options: [
          { value: "eu", label: "EU" },
          { value: "us", label: "US" },
        ],
        ...over,
      },
    ],
  });

const deps = { db: () => ({ db: kaiju.db }) };

let calls = 0;
async function ask(w: World, q: AskUserInput = input()): Promise<QuestionAnswer> {
  calls += 1;
  return createQuestion(deps.db(), caller(w, `call-${calls}`), q);
}

const runStatus = async (w: World) =>
  (await admin.query<{ status: string }>(`SELECT status FROM runs WHERE id = $1`, [w.run])).rows[0]
    ?.status;
const events = async (w: World) =>
  (
    await admin.query<{ type: string; payload: Record<string, unknown> }>(
      `SELECT type, payload FROM run_events WHERE team_id = $1 AND run_id = $2 ORDER BY seq`,
      [w.team, w.run],
    )
  ).rows;
const audits = async (w: World) =>
  (
    await admin.query<{ target: Record<string, unknown>; actor_id: string | null }>(
      `SELECT target, actor_id FROM audit_log WHERE team_id = $1 AND action = 'agent_question.resolved'
        ORDER BY seq`,
      [w.team],
    )
  ).rows;

const idOf = (a: QuestionAnswer) => {
  if (a.kind === "failed") throw new Error(a.message);
  return a.questionId;
};

async function rejects(p: Promise<unknown>): Promise<AgentQuestionError> {
  try {
    await p;
  } catch (err) {
    if (err instanceof AgentQuestionError) return err;
    throw err;
  }
  throw new Error("expected an AgentQuestionError");
}

describe("create and answer (ac-1)", () => {
  it("is idempotent on run and tool call, and the run waits until the answer", async () => {
    const w = await world();
    const c = caller(w, "tc-1");
    const first = await createQuestion(deps.db(), c, input());
    expect(first.kind).toBe("waiting");
    expect(await runStatus(w)).toBe("waiting_approval");
    const again = await createQuestion(deps.db(), c, input());
    expect(again).toEqual(first);
    const count = await admin.query(`SELECT 1 FROM agent_questions WHERE run_id = $1`, [w.run]);
    expect(count.rowCount).toBe(1);
    const id = idOf(first);
    const view = await answerQuestion(deps.db(), { teamId: w.team, userId: w.user }, id, {
      action: "answer",
      answers: { region: { choice: "eu" } },
    });
    expect(view).toMatchObject({ question_id: id, status: "answered", by: "member" });
    expect(await runStatus(w)).toBe("running");
    expect(await pollQuestion(deps.db(), c, id, true)).toEqual({
      kind: "result",
      questionId: id,
      result: { status: "answered", answers: { region: { choice: "eu" } } },
    });
    // A re-sent create after the answer returns the result too.
    expect(await createQuestion(deps.db(), c, input())).toMatchObject({ kind: "result" });
    const types = (await events(w)).map((e) => e.type);
    expect(types.filter((t) => t.startsWith("ask."))).toEqual(["ask.requested", "ask.resolved"]);
  });

  it("refuses a thread that is not the run's own (the table does not check it)", async () => {
    const w = await world();
    const elsewhere = await world();
    const answer = await createQuestion(
      deps.db(),
      { ...caller(w, "tc-x"), threadId: elsewhere.thread, teamId: w.team },
      input(),
    );
    expect(answer).toMatchObject({ kind: "failed", code: "not_found" });
  });
});

describe("who answers (ac-2)", () => {
  it("only the run's member: anyone else gets 404", async () => {
    const w = await world();
    const id = idOf(await ask(w));
    const err = await rejects(
      answerQuestion(deps.db(), { teamId: w.team, userId: w.other }, id, { action: "skip" }),
    );
    expect(err.status).toBe(404);
  });

  it("answered, expired and ended ones are 409; answers that do not fit are 400", async () => {
    const w = await world();
    const id = idOf(await ask(w));
    const me = { teamId: w.team, userId: w.user };
    const bad = await rejects(
      answerQuestion(deps.db(), me, id, { action: "answer", answers: { region: { choice: "x" } } }),
    );
    expect(bad.status).toBe(400);
    const missing = await rejects(
      answerQuestion(deps.db(), me, id, { action: "answer", answers: {} }),
    );
    expect(missing.status).toBe(400);
    expect((await answerQuestion(deps.db(), me, id, { action: "skip" })).status).toBe("skipped");
    const twice = await rejects(answerQuestion(deps.db(), me, id, { action: "skip" }));
    expect(twice).toMatchObject({ status: 409, code: "already_answered" });

    const w2 = await world();
    const late = idOf(await ask(w2));
    await admin.query(
      `UPDATE agent_questions SET expires_at = now() - interval '1 second' WHERE id = $1`,
      [late],
    );
    const expired = await rejects(
      answerQuestion(deps.db(), { teamId: w2.team, userId: w2.user }, late, { action: "skip" }),
    );
    expect(expired).toMatchObject({ status: 409, code: "expired" });

    const w3 = await world();
    const ended = idOf(await ask(w3));
    await admin.query(`UPDATE runs SET status = 'completed', ended_at = now() WHERE id = $1`, [
      w3.run,
    ]);
    const gone = await rejects(
      answerQuestion(deps.db(), { teamId: w3.team, userId: w3.user }, ended, { action: "skip" }),
    );
    expect(gone).toMatchObject({ status: 409, code: "run_not_active" });
  });
});

describe("limits (ac-3)", () => {
  it("a second question while one waits is declined busy, and busy declines count toward no limit", async () => {
    const w = await world();
    const first = idOf(await ask(w));
    for (let i = 0; i < ASK_USER_UNANSWERED_IN_A_ROW_MAX + 1; i += 1) {
      expect(await ask(w)).toMatchObject({
        kind: "result",
        result: { status: "declined", reason: "busy" },
      });
    }
    await answerQuestion(deps.db(), { teamId: w.team, userId: w.user }, first, { action: "skip" });
    // Six busy declines, but the member saw none of them: the next question is asked.
    expect((await ask(w)).kind).toBe("waiting");
  });

  it("secret_question declines count toward the in-a-row limit", async () => {
    const w = await world();
    const secret = input({ prompt: "What is your password?", kind: "text", options: undefined });
    for (let i = 0; i < ASK_USER_UNANSWERED_IN_A_ROW_MAX; i += 1) {
      expect(await ask(w, secret)).toMatchObject({ result: { reason: "secret_question" } });
    }
    expect(await ask(w)).toMatchObject({ result: { status: "declined", reason: "limit" } });
  });

  it(`declines past ${ASK_USER_PER_RUN_MAX} questions in a run`, async () => {
    const w = await world();
    for (let i = 0; i < ASK_USER_PER_RUN_MAX; i += 1) {
      await admin.query(
        `INSERT INTO agent_questions (team_id, run_id, thread_id, user_id, tool_call_id, request,
                                      status, answered_by, decided_by, expires_at, answered_at)
         VALUES ($1, $2, $3, $4, $5, '{"questions":[]}', 'skipped', 'member', $4, now(), now())`,
        [w.team, w.run, w.thread, w.user, `old-${i}`],
      );
    }
    expect(await ask(w)).toMatchObject({ result: { status: "declined", reason: "limit" } });
  });

  it(`declines after ${ASK_USER_UNANSWERED_IN_A_ROW_MAX} unanswered in a row, not after an answer`, async () => {
    const w = await world();
    const seed = (status: string, by: string, i: number) =>
      admin.query(
        `INSERT INTO agent_questions (team_id, run_id, thread_id, user_id, tool_call_id, request,
                                      status, answered_by, decided_by, expires_at, answered_at, created_at)
         VALUES ($1, $2, $3, $4, $5, '{"questions":[]}', $6, $7, $8, now(), now(),
                 now() - make_interval(secs => 100 - $9))`,
        [
          w.team,
          w.run,
          w.thread,
          w.user,
          `seed-${i}`,
          status,
          by,
          by === "member" ? w.user : null,
          i,
        ],
      );
    for (let i = 0; i < ASK_USER_UNANSWERED_IN_A_ROW_MAX - 1; i += 1) {
      await seed("timed_out", "timeout", i);
    }
    // Four unanswered: still asks.
    const fifth = await ask(w);
    expect(fifth.kind).toBe("waiting");
    await admin.query(
      `UPDATE agent_questions SET status = 'timed_out', answered_by = 'timeout', answered_at = now()
        WHERE id = $1`,
      [idOf(fifth)],
    );
    expect(await ask(w)).toMatchObject({ result: { status: "declined", reason: "limit" } });
    // The member answering one starts the count again.
    await seed("answered", "member", 99);
    await admin.query(`UPDATE agent_questions SET answers = '{}' WHERE tool_call_id = 'seed-99'`);
    expect((await ask(w)).kind).toBe("waiting");
  });

  it("refuses a question that looks like it asks for a secret, whole", async () => {
    const w = await world();
    expect(
      await ask(w, input({ prompt: "What is your API key?", kind: "text", options: undefined })),
    ).toMatchObject({
      result: { status: "declined", reason: "secret_question" },
    });
    expect(
      await ask(
        w,
        input({
          options: [
            { value: "a", label: "Paste the token" },
            { value: "b", label: "B" },
          ],
        }),
      ),
    ).toMatchObject({ result: { status: "declined", reason: "secret_question" } });
    expect(await runStatus(w)).toBe("running");
    const resolved = (await events(w)).filter((e) => e.type === "ask.resolved");
    expect(resolved.map((e) => e.payload.reason)).toEqual(["secret_question", "secret_question"]);
  });
});

describe("unattended runs (ac-4)", () => {
  it("a scheduled run declines at once and records a skipped action", async () => {
    const w = await world({ trigger: "schedule", mode: "auto" });
    expect(await ask(w)).toMatchObject({ result: { status: "declined", reason: "unattended" } });
    expect(await runStatus(w)).toBe("running");
    const skipped = await admin.query<{ reason: string; tool: string }>(
      `SELECT reason, tool FROM run_skipped_actions WHERE run_id = $1`,
      [w.run],
    );
    expect(skipped.rows).toEqual([{ reason: "question_declined", tool: "ask_user" }]);
  });

  it("a skill eval's run declines at once; Auto mode asks", async () => {
    const evalRun = await world({ skillEval: true });
    expect(await ask(evalRun)).toMatchObject({ result: { reason: "unattended" } });
    const auto = await world({ mode: "auto" });
    expect((await ask(auto)).kind).toBe("waiting");
  });
});

describe("the end of a question (ac-5)", () => {
  it("Stop cancels it before the run's terminal event", async () => {
    const w = await world();
    const c = caller(w, "tc-stop");
    const id = idOf(await createQuestion(deps.db(), c, input()));
    await withAppendTx(kaiju.db, w.team, async (tx) => {
      const thread = await lockThreadRow(tx, w.team, w.thread);
      const run = await lockRunRow(tx, w.team, w.run);
      if (!thread || !run) throw new Error("missing");
      await applyTransition(tx, thread, run, "cancelled", "user_cancelled", cancelledEvent(thread));
    });
    const row = await admin.query<{ status: string; answered_by: string }>(
      `SELECT status, answered_by FROM agent_questions WHERE id = $1`,
      [id],
    );
    expect(row.rows[0]).toEqual({ status: "cancelled", answered_by: "run_ended" });
    const types = (await events(w)).map((e) => e.type);
    expect(types.at(-1)).toBe("run.interrupted");
    expect(types.indexOf("ask.resolved")).toBeLessThan(types.indexOf("run.interrupted"));
    expect(await pollQuestion(deps.db(), c, id, true)).toMatchObject({
      kind: "failed",
      code: "run_not_active",
    });
  });

  it("a poll past its time times it out; the sweep times out a stranded one", async () => {
    const w = await world();
    const c = caller(w, "tc-late");
    const id = idOf(await createQuestion(deps.db(), c, input()));
    await admin.query(
      `UPDATE agent_questions SET created_at = now() - interval '31 minutes',
              expires_at = now() - interval '1 minute' WHERE id = $1`,
      [id],
    );
    const polled = await pollQuestion(deps.db(), c, id, true);
    expect(polled).toMatchObject({ kind: "result", result: { status: "timed_out" } });
    expect(
      polled.kind === "result" && polled.result.status === "timed_out" && polled.result.waited_s,
    ).toBeGreaterThan(1800);
    expect(await runStatus(w)).toBe("running");

    const s = await world();
    const stranded = idOf(await ask(s));
    expect(await sweepStrandedQuestions(kaiju.db)).toBe(0);
    await admin.query(
      `UPDATE agent_questions SET created_at = now() - interval '3 minutes', last_polled_at = NULL
        WHERE id = $1`,
      [stranded],
    );
    expect(await sweepStrandedQuestions(kaiju.db)).toBe(1);
    expect(await sweepStrandedQuestions(kaiju.db)).toBe(0);
    expect(await runStatus(s)).toBe("running");
  });

  it("audits status and counts only, never prompts or answers", async () => {
    const w = await world();
    const id = idOf(await ask(w));
    await answerQuestion(deps.db(), { teamId: w.team, userId: w.user }, id, {
      action: "answer",
      answers: { region: { choice: "eu" } },
    });
    const rows = await audits(w);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actor_id).toBe(w.user);
    expect(rows[0]?.target).toEqual({
      questionId: id,
      runId: w.run,
      threadId: w.thread,
      status: "answered",
      answeredBy: "member",
      decidedBy: w.user,
      questions: 1,
      answered: 1,
    });
    expect(JSON.stringify(rows)).not.toMatch(/region|Which|"eu"/);
  });
});

describe("a typed reply (ac-6)", () => {
  it("answers the waiting question replied, with the message as the result", async () => {
    const w = await world();
    const c = caller(w, "tc-reply");
    const id = idOf(await createQuestion(deps.db(), c, input()));
    const replied = await withAppendTx(kaiju.db, w.team, async (tx) => {
      const thread = await lockThreadRow(tx, w.team, w.thread);
      if (!thread) throw new Error("missing");
      return replyInThreadInTx(tx, w.team, thread, w.user, "EU please, and keep a copy");
    });
    expect(replied).toBe(w.run);
    expect(await runStatus(w)).toBe("running");
    expect(await pollQuestion(deps.db(), c, id, true)).toEqual({
      kind: "result",
      questionId: id,
      result: { status: "replied", text: "EU please, and keep a copy" },
    });
    // Another member's message never answers it.
    const w2 = await world();
    await ask(w2);
    const other = await withAppendTx(kaiju.db, w2.team, async (tx) => {
      const thread = await lockThreadRow(tx, w2.team, w2.thread);
      if (!thread) throw new Error("missing");
      return replyInThreadInTx(tx, w2.team, thread, w2.other, "me");
    });
    expect(other).toBeUndefined();
  });
});

describe("the held poll (AU-2)", () => {
  it("waits, and answers as soon as the hint says the question resolved", async () => {
    const w = await world();
    const c = caller(w, "tc-held");
    const id = idOf(await createQuestion(deps.db(), c, input()));
    const waiters = new QuestionWaiters();
    const sent: ServerToSandboxFrame[] = [];
    const spec = askPollSpec({
      db: kaiju.db,
      target: { teamId: w.team, userId: w.user },
      waiters,
      signal: new AbortController().signal,
      inFlight: { count: 0 },
      nested: { askEnded: () => false },
      log: { error: () => undefined, warn: () => undefined },
      holdMs: 20_000,
      send: (f) => {
        sent.push(f);
        return true;
      },
    });
    const frame = {
      v: 1 as const,
      type: "ask.poll" as const,
      request_id: "p1",
      run_id: w.run,
      thread_id: w.thread,
      tool_call_id: c.toolCallId,
      question_id: id,
    };
    const started = Date.now();
    const held = Promise.resolve(spec.act(frame, undefined as unknown as GatePassed));
    // Held: its first step answered waiting, and it now waits on the question.
    await waitFor(() => waiters.size === 1, "the poll to be held");
    expect(sent).toEqual([]);
    await answerQuestion(deps.db(), { teamId: w.team, userId: w.user }, id, { action: "skip" });
    waiters.onHint(id);
    await held;
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(sent).toEqual([
      {
        v: 1,
        type: "ask.poll_result",
        request_id: "p1",
        ok: true,
        op: "ask_result",
        question_id: id,
        result: { status: "skipped" },
      },
    ]);
    // A poll for another tool call of the run finds no question.
    sent.length = 0;
    await spec.act({ ...frame, tool_call_id: "someone-else" }, undefined as unknown as GatePassed);
    expect(sent[0]).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

describe("the wait setting (AU-3)", () => {
  it("defaults to 30 minutes, keeps 1-60 and audits a change", async () => {
    expect(await readAgentQuestionWaitMinutes(kaiju.db)).toBe(30);
    const store = (minutes: number) =>
      runWithAuditContext({ actor: { kind: "user", id: admin_ }, ip: null, userAgent: null }, () =>
        kaiju.db.transaction((tx) => storeAgentQuestionWaitMinutes(tx, minutes)),
      );
    const admin_ = (await world()).user;
    await store(5);
    expect(await readAgentQuestionWaitMinutes(kaiju.db)).toBe(5);
    await expect(store(61)).rejects.toThrow();
    const w = await world();
    const a = await ask(w);
    if (a.kind !== "waiting") throw new Error("not waiting");
    expect(a.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(5 * 60_000 + 1000);
    const audited = await admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE action = 'site.settings.updated'
        AND target->>'setting' = 'agent_question_wait_minutes'`,
    );
    expect(audited.rows.map((r) => r.target)).toEqual([
      { setting: "agent_question_wait_minutes", value: 5, previous: 30 },
    ]);
    await store(30);
  });
});

describe("a question asked by a script that ended (KOBE-1076)", () => {
  it("is cancelled for that call only, once; the run goes on and a late answer is refused", async () => {
    const w = await world();
    const c = caller(w, "cm1/1");
    const id = idOf(await createQuestion(deps.db(), c, input()));
    await cancelQuestionOfCall(kaiju.db, caller(w, "cm1/2"));
    await cancelQuestionOfCall(kaiju.db, { ...c, userId: w.other });
    expect(await runStatus(w)).toBe("waiting_approval");
    await cancelQuestionOfCall(kaiju.db, c);
    await cancelQuestionOfCall(kaiju.db, c);
    expect(await runStatus(w)).toBe("running");
    expect((await events(w)).filter((e) => e.type === "ask.resolved")).toHaveLength(1);
    expect((await audits(w)).map((a) => a.target)).toEqual([
      expect.objectContaining({ status: "cancelled" }),
    ]);
    await rejects(
      answerQuestion(deps.db(), { teamId: w.team, userId: w.user }, id, {
        action: "answer",
        answers: { region: { choice: "eu" } },
      }),
    );
  });
});
