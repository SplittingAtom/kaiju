import { pino } from "pino";
import { createDb } from "@kaiju/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { splitConnectorTaskResult } from "@kaiju/protocol";
import { waitFor } from "@kaiju/protocol/testing";
import { piName } from "../../testing/mcp-fixtures.js";
import {
  auth,
  callTool,
  fx,
  internalApp,
  KEYRING,
  post,
  world,
  type World,
} from "../mcp.test-helpers.js";
import type { TaskAnswer, TaskCaller, TaskRequest } from "./caller.js";
import { listNotifications } from "../../notifications/store.js";
import { ConnectorTaskPoller } from "./poller.js";
import { TASK_MAX_POLL_ERRORS } from "./limits.js";

/**
 * KOBE-987 (MCP-5, TK-1 "park and resume") against a real Postgres, with two server replicas: the
 * allow says tasks are parked; the proxy's task report stores the task (team-scoped, RLS) and puts
 * `tool.task` on the call's card; the background poller (any replica, after a restart too) polls
 * it through the proxy, posts a completed result as a new run of the thread's owner exactly once,
 * cancels it on Stop, on the member's request and when the conversation is deleted, and expires
 * it. Audited without content.
 */

/** A scripted mcp-proxy `/internal/v1/tasks`. */
class FakeTasks implements TaskCaller {
  readonly requests: TaskRequest[] = [];
  answers: TaskAnswer[] = [{ ok: true, task: { status: "working" } }];
  /** Holds every tasks/get until released (two replicas racing). */
  gate: Promise<void> | undefined;

  async request(request: TaskRequest): Promise<TaskAnswer> {
    this.requests.push(request);
    if (request.method === "tasks/cancel") return { ok: true };
    await this.gate;
    return this.answers.length > 1
      ? (this.answers.shift() as TaskAnswer)
      : (this.answers[0] as TaskAnswer);
  }

  methods(): string[] {
    return this.requests.map((r) => r.method);
  }
}

const fake = new FakeTasks();

/**
 * Both replicas have ticked over the held task: one holds its tasks/get (at the fake's gate),
 * the other has finished its pass without it (the lease keeps it out).
 */
async function racedWhileHeld(ticks: Promise<unknown>[], before: number, connectorId: string) {
  let settled = 0;
  for (const t of ticks) void t.then(() => (settled += 1));
  await waitFor(
    () => fake.requests.slice(before).some((r) => r.connectorId === connectorId) && settled >= 1,
    "one replica holding the task's tasks/get and the other done with its pass",
  );
}
let app: ReturnType<typeof internalApp>;
let clock = new Date();

beforeAll(async () => {
  await fx.setup([{}, {}], () => ({
    sandboxWire: { sweep: false },
    approvalKeys: KEYRING,
    taskCaller: fake,
  }));
  app = internalApp(fx.replica(0).deps.mcp);
});
afterAll(() => fx.teardown());

const poller = (replica: number) =>
  new ConnectorTaskPoller({
    db: fx.replica(replica).deps.database.db,
    caller: fake,
    reveal: () => Promise.resolve({ ok: false, failure: "not_connected" }),
    runs: fx.replica(replica).deps.runs,
    log: pino({ level: process.env.TASK_LOG ?? "silent" }),
    now: () => clock,
  });

/** Moves the poller's clock past the task's next poll. */
const later = (minutes = 2) => {
  clock = new Date(Date.now() + minutes * 60_000);
};

const TASK = { task_id: "task-1", status: "working", ttl_ms: 3_600_000, poll_interval_ms: 5_000 };

async function parked(w: World, task: Record<string, unknown> = TASK) {
  const allowed = await callTool(w, { tool: "get_issue", arguments: { q: "x" } }, w.token, app);
  expect(allowed.json).toMatchObject({ decision: "allow", tasks: true });
  const ticket = (allowed.json.progress as { ticket: string }).ticket;
  await fx.admin.query(
    `INSERT INTO run_events (team_id, run_id, type, payload) VALUES ($1, $2, 'tool.call', $3)`,
    [
      w.team,
      w.runId,
      JSON.stringify({
        tool_call_id: "tc-1",
        tool: piName(w.connector.name, "get_issue"),
        input: { q: "x" },
        risk: "read",
      }),
    ],
  );
  const res = await post(
    `/connectors/${w.connector.id}/tasks`,
    { ticket, task },
    auth(w.token),
    app,
  );
  return { res, ticket };
}

async function taskRow(w: World) {
  const { rows } = await fx.admin.query<{
    id: string;
    state: string;
    status_message: string | null;
    failure: string | null;
    resumed_run_id: string | null;
    tool_call_id: string | null;
    thread_id: string | null;
  }>(`SELECT * FROM connector_tasks WHERE team_id = $1`, [w.team]);
  return rows;
}

async function audits(w: World, action: string) {
  const { rows } = await fx.admin.query<{ target: Record<string, unknown>; actor_kind: string }>(
    `SELECT target, actor_kind FROM audit_log WHERE team_id = $1 AND action = $2 ORDER BY seq`,
    [w.team, action],
  );
  return rows;
}

describe("parking a task", () => {
  it("stores the task once, shows it on the call's card and audits it", async () => {
    const w = await world();
    const { res, ticket } = await parked(w);
    expect(res.status).toBe(201);
    // The proxy retried: still one task.
    const again = await post(
      `/connectors/${w.connector.id}/tasks`,
      { ticket, task: TASK },
      auth(w.token),
      app,
    );
    expect(again.status).toBe(201);
    const rows = await taskRow(w);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      state: "working",
      tool_call_id: "tc-1",
      thread_id: w.threadId,
    });
    const { rows: events } = await fx.admin.query<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM run_events WHERE team_id = $1 AND run_id = $2 AND type = 'tool.task'`,
      [w.team, w.runId],
    );
    expect(events.map((e) => e.payload)).toEqual([
      {
        tool_call_id: "tc-1",
        tool: piName(w.connector.name, "get_issue"),
        task: rows[0]?.id,
        state: "working",
      },
    ]);
    const created = await audits(w, "mcp.task.created");
    expect(created).toHaveLength(1);
    expect(created[0]?.target).toMatchObject({ taskRef: rows[0]?.id, runId: w.runId });
    expect(JSON.stringify(created[0]?.target)).not.toContain("task-1");
  });

  it("answers 409 when the run was stopped meanwhile (the proxy cancels it upstream)", async () => {
    const w = await world();
    await fx.admin.query(
      `UPDATE runs SET status = 'cancelled', ended_at = now(), stop_mode = 'abort',
              stop_requested_at = now() WHERE team_id = $1 AND id = $2`,
      [w.team, w.runId],
    );
    const allowed = await callTool(w, { tool: "get_issue", arguments: { q: "x" } }, w.token, app);
    // The run is over: the call is denied before it gets a ticket, or its report is refused.
    if (allowed.json.decision === "allow") {
      const ticket = (allowed.json.progress as { ticket: string }).ticket;
      const res = await post(
        `/connectors/${w.connector.id}/tasks`,
        { ticket, task: TASK },
        auth(w.token),
        app,
      );
      expect(res.status).toBe(409);
    }
    expect(await taskRow(w)).toEqual([]);
  });

  it("refuses another sandbox's ticket and bad bodies", async () => {
    const w = await world();
    const other = await world();
    const allowed = await callTool(w, { tool: "get_issue", arguments: { q: "x" } }, w.token, app);
    const ticket = (allowed.json.progress as { ticket: string }).ticket;
    const path = `/connectors/${w.connector.id}/tasks`;
    expect((await post(path, { ticket, task: TASK }, auth(other.token), app)).status).toBe(403);
    for (const bad of [
      { ticket, task: { ...TASK, task_id: "" } },
      { ticket, task: { ...TASK, status: "done" } },
      { ticket, task: { ...TASK, extra: 1 } },
      { task: TASK },
    ]) {
      expect((await post(path, bad, auth(w.token), app)).status).toBe(400);
    }
  });
});

describe("the poller", () => {
  it("keeps polling an open task, survives a restart and resumes the conversation once", async () => {
    const w = await world();
    await parked(w);
    fake.answers = [{ ok: true, task: { status: "working", status_message: "Building 2 of 3" } }];
    later();
    expect(await poller(0).tick()).toBeGreaterThanOrEqual(1);
    expect((await taskRow(w))[0]).toMatchObject({
      state: "working",
      status_message: "Building 2 of 3",
    });
    // Not due again yet: nothing is polled.
    const polled = fake.requests.length;
    await poller(0).tick();
    expect(fake.requests.length).toBe(polled);

    // A "restarted" replica (a new poller on the other replica) picks it up from the table.
    fake.answers = [
      {
        ok: true,
        task: {
          status: "completed",
          result: { content: [{ type: "text", text: "Build 42 passed" }] },
        },
      },
    ];
    later(5);
    await poller(1).tick();
    const [row] = await taskRow(w);
    expect(row).toMatchObject({ state: "completed", failure: null });
    expect(row?.resumed_run_id).toEqual(expect.any(String));
    const { rows: resumed } = await fx.admin.query<{
      input: string;
      thread_id: string;
      client_key: string;
    }>(`SELECT input, thread_id, client_key FROM runs WHERE team_id = $1 AND id = $2`, [
      w.team,
      row?.resumed_run_id,
    ]);
    expect(resumed[0]?.thread_id).toBe(w.threadId);
    expect(resumed[0]?.client_key).toBe(`connector-task:${row?.id}`);
    expect(splitConnectorTaskResult(resumed[0]?.input ?? "")).toEqual({
      connector: w.connector.name,
      tool: "get_issue",
      status: "completed",
      text: "Build 42 passed",
    });
    const completed = await audits(w, "mcp.task.completed");
    expect(completed.map((a) => a.target.resumedRunId)).toEqual([row?.resumed_run_id]);
    expect(JSON.stringify(completed)).not.toContain("Build 42");
  });

  it("two replicas never poll or resume one task twice", async () => {
    const w = await world();
    await parked(w);
    const before = fake.requests.length;
    let release = () => {};
    fake.gate = new Promise<void>((r) => {
      release = r;
    });
    fake.answers = [
      {
        ok: true,
        task: { status: "completed", result: { content: [{ type: "text", text: "ok" }] } },
      },
    ];
    later(3);
    const ticks = [poller(0).tick(), poller(1).tick()];
    await racedWhileHeld(ticks, before, w.connector.id);
    release();
    await Promise.all(ticks);
    fake.gate = undefined;
    const mine = fake.requests.slice(before).filter((r) => r.connectorId === w.connector.id);
    expect(mine.map((r) => r.method)).toEqual(["tasks/get"]);
    const { rows } = await fx.admin.query<{ n: string }>(
      `SELECT count(*) AS n FROM runs WHERE team_id = $1 AND client_key LIKE 'connector-task:%'`,
      [w.team],
    );
    expect(Number(rows[0]?.n)).toBe(1);
    expect(await audits(w, "mcp.task.completed")).toHaveLength(1);
  });

  it("cancels the task upstream when the run is stopped", async () => {
    const w = await world();
    await parked(w);
    await fx.admin.query(
      `UPDATE runs SET status = 'cancelled', ended_at = now(), stop_mode = 'abort',
              stop_requested_at = now() WHERE team_id = $1 AND id = $2`,
      [w.team, w.runId],
    );
    clock = new Date();
    const before = fake.requests.length;
    await poller(0).tick();
    expect(
      fake.requests
        .slice(before)
        .filter((r) => r.connectorId === w.connector.id)
        .map((r) => r.method),
    ).toEqual(["tasks/cancel"]);
    expect((await taskRow(w))[0]?.state).toBe("cancelled");
    expect((await audits(w, "mcp.task.cancelled"))[0]?.target).toMatchObject({ cause: "stopped" });
  });

  it("lets the thread's owner stop a task from its card, and lists it for the card", async () => {
    const w = await world();
    await parked(w);
    w.owner.browser.team = w.team;
    const list = await w.owner.browser.get(`/v1/threads/${w.threadId}/connector-tasks`);
    expect(list.status).toBe(200);
    const [view] = (list.json as { tasks: Record<string, unknown>[] }).tasks;
    expect(view).toMatchObject({
      tool_call_id: "tc-1",
      state: "working",
      connector_name: w.connector.name,
      tool: piName(w.connector.name, "get_issue"),
    });
    const stop = await w.owner.browser.post(
      `/v1/threads/${w.threadId}/connector-tasks/${String(view?.id)}/cancel`,
    );
    expect(stop.status).toBe(202);
    const again = await w.owner.browser.post(
      `/v1/threads/${w.threadId}/connector-tasks/${String(view?.id)}/cancel`,
    );
    expect(again.status).toBe(404);
    const before = fake.requests.length;
    await poller(1).tick();
    expect(
      fake.requests
        .slice(before)
        .filter((r) => r.connectorId === w.connector.id)
        .map((r) => r.method),
    ).toEqual(["tasks/cancel"]);
    expect((await taskRow(w))[0]?.state).toBe("cancelled");
    expect((await audits(w, "mcp.task.cancelled"))[0]?.target).toMatchObject({ cause: "member" });
  });

  it("cancels and drops the task of a deleted conversation", async () => {
    const w = await world();
    await parked(w);
    await fx.admin.query(`DELETE FROM threads WHERE team_id = $1 AND id = $2`, [
      w.team,
      w.threadId,
    ]);
    expect((await taskRow(w))[0]?.thread_id).toBeNull();
    const before = fake.requests.length;
    await poller(0).tick();
    expect(
      fake.requests
        .slice(before)
        .filter((r) => r.connectorId === w.connector.id)
        .map((r) => r.method),
    ).toEqual(["tasks/cancel"]);
    expect(await taskRow(w)).toEqual([]);
    expect((await audits(w, "mcp.task.cancelled"))[0]?.target).toMatchObject({
      cause: "thread_deleted",
    });
  });

  it("expires a task past its time-to-live without polling it", async () => {
    const w = await world();
    await parked(w, { ...TASK, ttl_ms: 60_000 });
    later(10);
    const before = fake.requests.length;
    await poller(0).tick();
    expect(fake.requests.slice(before).filter((r) => r.connectorId === w.connector.id)).toEqual([]);
    expect((await taskRow(w))[0]).toMatchObject({ state: "expired", failure: "expired" });
    expect((await audits(w, "mcp.task.failed"))[0]?.target).toMatchObject({ failure: "expired" });
  });

  it("says a failed task failed, and gives up after repeated failed polls", async () => {
    const failing = await world();
    await parked(failing);
    fake.answers = [{ ok: true, task: { status: "failed", error: { code: -1, message: "x" } } }];
    later(3);
    await poller(0).tick();
    expect((await taskRow(failing))[0]).toMatchObject({ state: "failed", failure: "task_failed" });

    const flaky = await world();
    await parked(flaky);
    fake.answers = [{ ok: false, failure: "unreachable" }];
    for (let i = 0; i < TASK_MAX_POLL_ERRORS; i += 1) {
      later(10 + i * 5);
      await poller(i % 2).tick();
    }
    expect((await taskRow(flaky))[0]).toMatchObject({
      state: "failed",
      failure: "upstream_failed",
    });
  });
});

describe("an idle Workspace's tick (KOBE-1049: one cheap check, no claim)", () => {
  /** A poller on its own pool that records every statement and its parameters. */
  async function loggedPoller() {
    const logged = createDb(fx.database.appUrl, { max: 1 });
    const sent: { text: string; values: readonly unknown[] }[] = [];
    logged.pool.on("connect", (client) => {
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
    const p = new ConnectorTaskPoller({
      db: logged.db,
      caller: fake,
      reveal: () => Promise.resolve({ ok: false, failure: "not_connected" }),
      runs: fx.replica(0).deps.runs,
      log: pino({ level: "silent" }),
      now: () => clock,
    });
    return { p, sent, close: () => logged.close() };
  }

  /** The orphan deletes and due-task claims one tick sent for this team. */
  const writesFor = (sent: readonly { text: string; values: readonly unknown[] }[], team: string) =>
    sent
      .filter((s) => s.values.includes(team))
      .flatMap((s) =>
        /^\s*DELETE FROM connector_tasks/i.test(s.text)
          ? ["delete"]
          : /^\s*WITH due AS/i.test(s.text)
            ? ["claim"]
            : [],
      );

  it("a Workspace without tasks gets neither the orphan delete nor the claim", async () => {
    const idle = await world();
    const { p, sent, close } = await loggedPoller();
    try {
      await p.tick();
    } finally {
      await close();
    }
    expect(sent.some((s) => s.values.includes(idle.team))).toBe(true);
    expect(writesFor(sent, idle.team)).toEqual([]);
  });

  it("a Workspace with an open task is still claimed and polled", async () => {
    const w = await world();
    await parked(w);
    later(10);
    const { p, sent, close } = await loggedPoller();
    const before = fake.requests.length;
    try {
      await p.tick();
    } finally {
      await close();
    }
    expect(writesFor(sent, w.team)).toEqual(["claim"]);
    expect(
      fake.requests
        .slice(before)
        .filter((r) => r.connectorId === w.connector.id)
        .map((r) => r.method),
    ).toEqual(["tasks/get"]);
  });

  it("an ended task whose conversation was deleted is still dropped", async () => {
    const w = await world();
    await parked(w);
    await fx.admin.query(
      `UPDATE connector_tasks SET state = 'completed', ended_at = now() WHERE team_id = $1`,
      [w.team],
    );
    await fx.admin.query(`DELETE FROM threads WHERE team_id = $1 AND id = $2`, [
      w.team,
      w.threadId,
    ]);
    expect((await taskRow(w))[0]).toMatchObject({ state: "completed", thread_id: null });
    const { p, sent, close } = await loggedPoller();
    try {
      await p.tick();
    } finally {
      await close();
    }
    expect(writesFor(sent, w.team)).toEqual(["delete"]);
    expect(await taskRow(w)).toEqual([]);
  });
});

describe("telling the member a task ended badly (KOBE-1024, TK-2)", () => {
  async function notices(w: World) {
    const { rows } = await fx.admin.query<{
      kind: string;
      user_id: string;
      thread_id: string;
      run_id: string | null;
      connector_task_id: string;
    }>(
      `SELECT kind, user_id, thread_id, run_id, connector_task_id FROM notifications
        WHERE team_id = $1 AND kind LIKE 'mcp.task.%'`,
      [w.team],
    );
    return rows;
  }

  it("a failed task notifies once, even with two replicas racing, and wakes no agent", async () => {
    const w = await world();
    await parked(w);
    const runs = async () =>
      Number(
        (
          await fx.admin.query<{ n: string }>(`SELECT count(*) AS n FROM runs WHERE team_id = $1`, [
            w.team,
          ])
        ).rows[0]?.n,
      );
    const runsBefore = await runs();
    let release = () => {};
    fake.gate = new Promise<void>((r) => {
      release = r;
    });
    fake.answers = [
      {
        ok: true,
        task: { status: "failed", status_message: "Quota hit", error: { code: 1, message: "x" } },
      },
    ];
    const before = fake.requests.length;
    later(3);
    const ticks = [poller(0).tick(), poller(1).tick()];
    await racedWhileHeld(ticks, before, w.connector.id);
    release();
    await Promise.all(ticks);
    fake.gate = undefined;
    // A later pass, after the end, adds nothing.
    later(30);
    await poller(0).tick();
    const [row] = await taskRow(w);
    const found = await notices(w);
    expect(found).toEqual([
      {
        kind: "mcp.task.failed",
        user_id: w.owner.id,
        thread_id: w.threadId,
        run_id: null,
        connector_task_id: row?.id,
      },
    ]);
    expect(await runs()).toBe(runsBefore);
    const page = await listNotifications(
      fx.replica(0).deps.database.db,
      { teamId: w.team, userId: w.owner.id },
      { unread: false, limit: 50 },
      null,
    );
    expect(page.notifications.map((n) => n.kind)).toContain("mcp.task.failed");
    const listed = page.notifications.find((n) => n.kind === "mcp.task.failed");
    expect(listed).toMatchObject({
      thread_id: w.threadId,
      connector_name: w.connector.name,
      task_failure: "task_failed",
      task_message: "Quota hit",
    });
  });

  it("an expired task notifies once; a completed one does not", async () => {
    const expired = await world();
    await parked(expired, { ...TASK, ttl_ms: 60_000 });
    later(10);
    await poller(0).tick();
    await poller(1).tick();
    expect((await notices(expired)).map((n) => n.kind)).toEqual(["mcp.task.expired"]);

    const done = await world();
    await parked(done);
    fake.answers = [
      {
        ok: true,
        task: { status: "completed", result: { content: [{ type: "text", text: "ok" }] } },
      },
    ];
    later(3);
    await poller(0).tick();
    expect((await taskRow(done))[0]).toMatchObject({ state: "completed" });
    expect(await notices(done)).toEqual([]);
  });

  it("a task the member cancelled does not notify", async () => {
    const w = await world();
    await parked(w);
    await fx.admin.query(
      `UPDATE runs SET status = 'cancelled', ended_at = now(), stop_mode = 'abort',
              stop_requested_at = now() WHERE team_id = $1 AND id = $2`,
      [w.team, w.runId],
    );
    clock = new Date();
    await poller(0).tick();
    expect(await notices(w)).toEqual([]);
  });
});
