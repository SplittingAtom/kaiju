import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { askUserInputSchema } from "@kaiju/protocol";
import { pino } from "pino";
import { ConnectorTaskPoller } from "../mcp/tasks/poller.js";
import { registerConnector } from "../testing/mcp-fixtures.js";
import { RunFixture } from "../testing/run-fixture.js";
import { createQuestion } from "./service.js";

/**
 * KOBE-1169 (AU-4) through the member's send: a message while the agent's question waits answers
 * it (`replied`) and queues nothing; the same request resent with its Idempotency-Key (the web
 * resends once on a dropped connection, KOBE-1155) answers with the same result, no second
 * message and no new run.
 */
const f = new RunFixture();

beforeAll(async () => {
  await f.setup();
});

afterAll(async () => {
  await f.teardown();
});

describe("a typed reply sent twice (AU-4, KOBE-1155 resend)", () => {
  it("answers the question once and the resend with the same result", async () => {
    const w = await f.world();
    const ws = await f.connect(w, 0);
    const threadId = await f.thread(w.owner);
    const runId = await f.message(w.owner, threadId, "set up the report");
    await ws.started(runId);
    await f.until(w.team, runId, "running");
    const asked = await createQuestion(
      { db: f.fx.replica(0).deps.database.db },
      { teamId: w.team, userId: w.owner.id, runId, threadId, toolCallId: "tc-ask" },
      askUserInputSchema.parse({
        questions: [{ id: "region", prompt: "Which region?", kind: "text" }],
      }),
    );
    expect(asked.kind).toBe("waiting");
    await f.until(w.team, runId, "waiting_approval");

    const send = (replica: number) =>
      f
        .on(replica, w.owner)
        .request(
          "POST",
          `/v1/threads/${threadId}/messages`,
          { content: "EU, please" },
          { "idempotency-key": "reply-1" },
        );
    const first = await send(0);
    expect(first.status, JSON.stringify(first.json)).toBe(201);
    expect(first.json).toMatchObject({ run_id: runId, queued: false });
    const again = await send(1);
    expect(again.status).toBe(201);
    expect(again.json).toEqual(first.json);

    const runs = await f.fx.admin.query(
      `SELECT id FROM runs WHERE team_id = $1 AND thread_id = $2`,
      [w.team, threadId],
    );
    expect(runs.rowCount).toBe(1);
    const steers = (await f.types(w.team, runId)).filter((t) => t === "steer.applied");
    expect(steers).toHaveLength(1);
    const q = await f.fx.admin.query<{ status: string; reply_client_key: string }>(
      `SELECT status, reply_client_key FROM agent_questions WHERE team_id = $1 AND run_id = $2`,
      [w.team, runId],
    );
    expect(q.rows).toEqual([{ status: "replied", reply_client_key: "reply-1" }]);
    expect(await f.status(w.team, runId)).toBe("running");
  });
});

describe("a connector task that ends while a question waits (KOBE-1212)", () => {
  it("never answers it: the result waits its turn, and the member still answers", async () => {
    const w = await f.world();
    const ws = await f.connect(w, 0);
    const threadId = await f.thread(w.owner);
    const runId = await f.message(w.owner, threadId, "set up the report");
    const start = await ws.started(runId);
    await f.until(w.team, runId, "running");
    const { deps } = f.fx.replica(0);
    await createQuestion(
      { db: deps.database.db },
      { teamId: w.team, userId: w.owner.id, runId, threadId, toolCallId: "tc-ask" },
      askUserInputSchema.parse({
        questions: [{ id: "region", prompt: "Which region?", kind: "text" }],
      }),
    );
    await f.until(w.team, runId, "waiting_approval");

    const connector = await registerConnector(f.fx.admin);
    await f.fx.admin.query(
      `INSERT INTO connector_tasks (team_id, thread_id, run_id, user_id, connector_id, tool, pi_name,
                                    task_id, state, poll_interval_ms, expires_at, next_poll_at)
       VALUES ($1, $2, $3, $4, $5, 'build', 'build', 'task-q', 'working', 5000,
               now() + interval '1 hour', now() - interval '1 second')`,
      [w.team, threadId, runId, w.owner.id, connector.id],
    );
    const content = [{ type: "text", text: "US, says the connector" }];
    await new ConnectorTaskPoller({
      db: deps.database.db,
      caller: {
        request: () =>
          Promise.resolve({ ok: true, task: { status: "completed", result: { content } } }),
      },
      reveal: () => Promise.resolve({ ok: false, failure: "not_connected" }),
      runs: deps.runs,
      log: pino({ level: "silent" }),
    }).tick();

    const question = async () =>
      (
        await f.fx.admin.query<{ status: string }>(
          `SELECT status FROM agent_questions WHERE team_id = $1 AND run_id = $2`,
          [w.team, runId],
        )
      ).rows[0]?.status;
    expect(await question()).toBe("pending");
    expect(await f.status(w.team, runId)).toBe("waiting_approval");
    const { rows } = await f.fx.admin.query<{ id: string; status: string }>(
      `SELECT id, status FROM runs WHERE team_id = $1 AND client_key LIKE 'connector-task:%'`,
      [w.team],
    );
    expect(rows).toEqual([{ id: expect.any(String), status: "queued" }]);

    // The queued result doesn't stand between the member and the question.
    const reply = await f
      .on(0, w.owner)
      .request("POST", `/v1/threads/${threadId}/messages`, { content: "EU, please" });
    expect(reply.json).toMatchObject({ run_id: runId, queued: false });
    expect(await question()).toBe("replied");
    await f.until(w.team, runId, "running");

    // And it goes on once that run is done.
    ws.reply(start, "Done for the EU.");
    await f.until(w.team, runId, "completed");
    const resumed = await ws.started(rows[0]?.id ?? "");
    expect(resumed.message).toContain("US, says the connector");
  });
});
