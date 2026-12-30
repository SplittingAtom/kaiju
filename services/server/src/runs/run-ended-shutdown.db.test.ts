import { sql } from "@kaiju/db";
import { waitFor } from "@kaiju/protocol/testing";
import { beforeAll, describe, expect, it } from "vitest";
import { RunFixture } from "../testing/run-fixture.js";

/**
 * KOBE-1175: after a run ends, the sandbox wire's run-ended hook binds the run's prompt entry and
 * advances the thread's queue. Shutdown (the deps' close, which ends the pools last) must wait for
 * a hook in flight: before the fix it ended the pools under it ("Cannot use a pool after calling
 * end on the pool"). This file tears its fixture down inside the test, so it holds one test.
 */
const f = new RunFixture();

beforeAll(async () => {
  await f.setup();
});

describe("run-ended work at shutdown (KOBE-1175)", () => {
  it("the deps' close waits for a run-ended hook in flight before the pools end", async () => {
    const w = await f.world();
    const ws = await f.connect(w, 0);
    const threadId = await f.thread(w.owner);

    // Hold every replica's run-ended work at a gate, then let it use the database.
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started: string[] = [];
    const outcome: string[] = [];
    for (const r of f.fx.replicas) {
      const db = r.deps.database.db;
      r.deps.runs.onRunEnded = async (event) => {
        started.push(event.runId);
        await gate;
        try {
          await db.execute(sql`SELECT 1`);
          outcome.push("ok");
        } catch (err) {
          outcome.push(err instanceof Error ? err.message : String(err));
        }
      };
    }

    const res = await f.send(w.owner, threadId, "end me", 0);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const runId = res.json.run_id as string;
    ws.reply(await ws.started(runId), "done");
    await f.until(w.team, runId, "completed");
    await waitFor(() => started.includes(runId), "the run-ended hook");

    let tornDown = false;
    const teardown = f.teardown().then(() => {
      tornDown = true;
    });
    // eslint-disable-next-line kaiju/no-test-sleep -- the point: give teardown time to end the pools
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(tornDown).toBe(false);
    release();
    await teardown;
    expect(outcome).toEqual(["ok"]);
  });
});
