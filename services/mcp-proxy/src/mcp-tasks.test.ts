import { createHash, randomUUID } from "node:crypto";
import { pino } from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withTestLoopback } from "@kaiju/address-policy/testing";
import { canonicalJson } from "@kaiju/protocol";
import { generateSessionKeyPair, signSessionToken } from "@kaiju/session-token";
import { createApp, createInternalApp } from "./app.js";
import { DEFAULT_LIMITS } from "./config.js";
import { NO_GRANTS } from "./credentials.js";
import { createLimiter } from "./limits.js";
import type {
  CallDecision,
  CallQuery,
  PolicyServer,
  ServerAnswer,
  TaskReport,
  TaskReportAnswer,
} from "./server-client.js";
import { PARKED_MESSAGE, TASK_NOT_TAKEN_MESSAGE, TASK_STOPPED_MESSAGE } from "./task-park.js";
import { parseCreatedTask, parseTaskState } from "./tasks.js";
import { FakeTasksUpstream, TASKS_EXTENSION } from "./testing/fake-tasks-upstream.js";
import { createUpstreamClient, type UpstreamClient } from "./upstream.js";

/**
 * KOBE-987 (MCP-5, the Tasks extension): against a scripted modern upstream that answers
 * `tools/call` with a task. The proxy declares the extension only when the server's allow says
 * it parks tasks; a stored task is answered to Pi as "parked"; a task the server did not take is
 * cancelled upstream at once; the server's internal `/internal/v1/tasks` polls and cancels.
 */
const PAIR = generateSessionKeyPair();
const CONNECTOR = randomUUID();
const THREAD = randomUUID();
const KEY = "k".repeat(40);
const CAPS = "io.modelcontextprotocol/clientCapabilities";

function token(): string {
  const now = Math.floor(Date.now() / 1000);
  return signSessionToken(
    {
      iss: "kobe-server",
      aud: "kobe.mcp-proxy",
      sub: randomUUID(),
      team_id: randomUUID(),
      user_id: randomUUID(),
      iat: now,
      exp: now + 600,
      jti: `t-${randomUUID()}`,
    },
    PAIR.signing,
  );
}

const sha = (args: unknown) => createHash("sha256").update(canonicalJson(args)).digest("hex");

class Server implements Pick<PolicyServer, "decide" | "reportTask"> {
  upstreamUrl = "";
  tasks = true;
  answer: TaskReportAnswer = "stored";
  readonly reports: { ticket: string; task: TaskReport }[] = [];

  decide(_t: string, query: CallQuery): Promise<ServerAnswer<CallDecision>> {
    return Promise.resolve({
      ok: true,
      value: {
        decision: "allow",
        connector: { id: query.connectorId, name: "ci", url: this.upstreamUrl, auth_kind: "none" },
        tool: { name: query.tool, pi_name: `mcp__ci__${query.tool}`, model_visible: true },
        input_sha256: sha(query.arguments),
        reason: "risk_read",
        progress: { ticket: "tkt-1" },
        ...(this.tasks ? { tasks: true } : {}),
      },
    });
  }

  reportTask(_t: string, _c: string, ticket: string, task: TaskReport): Promise<TaskReportAnswer> {
    this.reports.push({ ticket, task });
    return Promise.resolve(this.answer);
  }
}

const fake = new FakeTasksUpstream();
let upstream: UpstreamClient;
let server: Server;

function app() {
  return createApp({
    sessionVerifyKeys: PAIR.verify,
    server: server as unknown as PolicyServer,
    upstream,
    credentials: NO_GRANTS,
    limiter: createLimiter({
      burst: 100,
      perSecond: 100,
      callsPerSandbox: 8,
      maxConcurrentCalls: 32,
    }),
    limits: { ...DEFAULT_LIMITS, upstreamTimeoutMs: 5_000 },
    log: pino({ level: "silent" }),
  });
}

async function call(): Promise<Record<string, unknown>> {
  const res = await app().request(
    new Request(`http://proxy/v1/mcp/${CONNECTOR}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token()}`,
        "content-type": "application/json",
        "kaiju-thread-id": THREAD,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "build", arguments: { ref: "main" } },
      }),
    }),
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { result: Record<string, unknown> }).result;
}

const textOf = (result: Record<string, unknown>) =>
  (result.content as { text: string }[]).map((c) => c.text).join("");

const declaredTasks = (params: Record<string, unknown>) => {
  const caps = (params._meta as Record<string, { extensions?: Record<string, unknown> }>)[CAPS];
  return caps?.extensions?.[TASKS_EXTENSION] !== undefined;
};

beforeAll(async () => {
  await fake.start();
  upstream = createUpstreamClient({
    policy: {
      allowInsecureHttp: true,
      allowedPorts: [Number(new URL(fake.url).port)],
      allowedInternalCidrs: [],
      deniedCidrs: [],
    },
    maxResponseBytes: 1024 * 1024,
    addresses: withTestLoopback(),
    legacyVerdictTtlMs: 0,
  });
});
afterAll(async () => {
  await upstream.close();
  await fake.stop();
});
beforeEach(() => {
  server = new Server();
  server.upstreamUrl = fake.url;
  fake.reset();
});

describe("task-augmented tool calls", () => {
  it("declares the extension, reports the task to the server and tells Pi it is parked", async () => {
    const result = await call();
    expect(result.isError).toBeUndefined();
    expect(textOf(result)).toBe(PARKED_MESSAGE);
    const sent = fake.received.find((r) => r.method === "tools/call");
    expect(sent && declaredTasks(sent.params)).toBe(true);
    expect(server.reports).toEqual([
      {
        ticket: "tkt-1",
        task: { task_id: "task-1", status: "working", ttl_ms: 3_600_000, poll_interval_ms: 5_000 },
      },
    ]);
    expect(fake.methods()).not.toContain("tasks/cancel");
  });

  it("does not declare the extension when the server cannot park the call", async () => {
    server.tasks = false;
    const result = await call();
    expect(textOf(result)).toBe("done at once");
    const sent = fake.received.find((r) => r.method === "tools/call");
    expect(sent && declaredTasks(sent.params)).toBe(false);
    expect(server.reports).toEqual([]);
  });

  it("cancels the task upstream when the server did not take it", async () => {
    server.answer = "unavailable";
    const result = await call();
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe(TASK_NOT_TAKEN_MESSAGE);
    const cancel = fake.received.find((r) => r.method === "tasks/cancel");
    expect(cancel?.params.taskId).toBe("task-1");
    expect(cancel?.headers["mcp-name"]).toBe("task-1");
  });

  it("cancels the task upstream when the run was stopped meanwhile", async () => {
    server.answer = "ended";
    const result = await call();
    expect(textOf(result)).toBe(TASK_STOPPED_MESSAGE);
    expect(fake.methods()).toContain("tasks/cancel");
  });

  it("refuses a task handle it cannot read, without reporting it", async () => {
    fake.reset({ created: { taskId: "" } });
    const result = await call();
    expect(result.isError).toBe(true);
    expect(server.reports).toEqual([]);
  });
});

describe("/internal/v1/tasks", () => {
  const internal = () =>
    createInternalApp(undefined, undefined, undefined, {
      internalKey: KEY,
      upstream,
      timeoutMs: 5_000,
      registeredUrl: (id) => Promise.resolve(id === CONNECTOR ? fake.url : undefined),
    });
  const send = (body: Record<string, unknown>, key = KEY) =>
    internal().request(
      new Request("http://proxy/internal/v1/tasks", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ connector_id: CONNECTOR, url: fake.url, ...body }),
      }),
    );

  it("polls a task with tasks/get and returns its bounded state", async () => {
    fake.reset({
      states: [
        { status: "working", statusMessage: "step 2 of 3", pollIntervalMs: 2_000 },
        { status: "completed", result: { content: [{ type: "text", text: "built" }] } },
      ],
    });
    const first = await send({ method: "tasks/get", task_id: "task-1" });
    expect(await first.json()).toEqual({
      ok: true,
      task: { status: "working", status_message: "step 2 of 3", poll_interval_ms: 2_000 },
    });
    const second = await send({ method: "tasks/get", task_id: "task-1" });
    expect(await second.json()).toEqual({
      ok: true,
      task: { status: "completed", result: { content: [{ type: "text", text: "built" }] } },
    });
    const get = fake.received.find((r) => r.method === "tasks/get");
    expect(get?.headers["mcp-method"]).toBe("tasks/get");
    expect(get?.headers["mcp-name"]).toBe("task-1");
    expect(get && declaredTasks(get.params)).toBe(true);
  });

  it("cancels a task with tasks/cancel", async () => {
    const res = await send({ method: "tasks/cancel", task_id: "task-1" });
    expect(await res.json()).toEqual({ ok: true });
    expect(fake.methods()).toContain("tasks/cancel");
  });

  it("passes on a failed task's error and an upstream refusal", async () => {
    fake.reset({ states: [{ status: "failed", error: { code: -32000, message: "boom" } }] });
    const failed = await send({ method: "tasks/get", task_id: "task-1" });
    expect(await failed.json()).toEqual({
      ok: true,
      task: { status: "failed", error: { code: -32000, message: "boom" } },
    });
    fake.reset({ errors: { "tasks/get": -32602 } });
    const refused = await send({ method: "tasks/get", task_id: "gone" });
    expect(await refused.json()).toMatchObject({ ok: false, failure: "rpc_error", code: -32602 });
  });

  it("refuses without the routes key, an unregistered URL or a bad body", async () => {
    expect((await send({ method: "tasks/get", task_id: "t" }, "x".repeat(40))).status).toBe(401);
    expect(
      (await send({ method: "tasks/get", task_id: "t", url: "http://127.0.0.1:1/mcp" })).status,
    ).toBe(403);
    expect((await send({ method: "tasks/list", task_id: "t" })).status).toBe(400);
    expect((await send({ method: "tasks/get", task_id: "has space" })).status).toBe(400);
  });
});

describe("tasks.ts bounds", () => {
  it("reads a created task and refuses a malformed one", () => {
    expect(
      parseCreatedTask({ resultType: "task", taskId: "a", status: "working", ttlMs: null }),
    ).toEqual({ taskId: "a", status: "working", ttlMs: null });
    expect(parseCreatedTask({ resultType: "task", taskId: "a", status: "nope" })).toBeUndefined();
    expect(parseCreatedTask({ resultType: "complete", taskId: "a" })).toBeUndefined();
    expect(
      parseCreatedTask({ resultType: "task", taskId: "x".repeat(257), status: "working" }),
    ).toBeUndefined();
  });

  it("cuts long status messages and needs a completed task's result", () => {
    const state = parseTaskState({ status: "working", statusMessage: "m".repeat(900) });
    expect(state?.statusMessage).toHaveLength(500);
    expect(parseTaskState({ status: "completed" })).toBeUndefined();
    expect(parseTaskState({ status: "input_required", inputRequests: {} })).toEqual({
      status: "input_required",
    });
  });
});
