import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { askUserInputSchema } from "@kaiju/protocol";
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
