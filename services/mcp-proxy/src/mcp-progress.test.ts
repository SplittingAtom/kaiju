import { createHash, randomUUID } from "node:crypto";
import { pino } from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withTestLoopback } from "@kaiju/address-policy/testing";
import { canonicalJson } from "@kaiju/protocol";
import { generateSessionKeyPair, signSessionToken } from "@kaiju/session-token";
import { createApp } from "./app.js";
import { DEFAULT_LIMITS } from "./config.js";
import { NO_GRANTS } from "./credentials.js";
import { createLimiter } from "./limits.js";
import type { ProgressAnswer, ProgressReport } from "./progress-relay.js";
import type {
  CallDecision,
  CallQuery,
  CallRef,
  PolicyServer,
  ServerAnswer,
} from "./server-client.js";
import { FakeUpstream } from "./testing/fake-upstream.js";
import { createUpstreamClient, type UpstreamClient } from "./upstream.js";

/**
 * KOBE-985 (MCP-3) through the sandbox-facing route: the allow's progress ticket turns on the
 * relay (progress to the server, rate-limited, latest wins); the call is cancelled upstream
 * when the server says the run ended, when Pi sends `notifications/cancelled` for it, or when Pi
 * goes away; and Pi is told the call was stopped.
 */
const PAIR = generateSessionKeyPair();
const SANDBOX = randomUUID();
const CONNECTOR = randomUUID();
const THREAD = randomUUID();

function token(): string {
  const now = Math.floor(Date.now() / 1000);
  return signSessionToken(
    {
      iss: "kobe-server",
      aud: "kobe.mcp-proxy",
      sub: SANDBOX,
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

class Server implements Pick<PolicyServer, "decide" | "reportProgress" | "cancelCall"> {
  upstreamUrl = "";
  ticket: string | undefined = "tkt-1";
  answer: ProgressAnswer = "active";
  /** The fake server's record of cancels (KOBE-1023): consumed by the next report on the call. */
  readonly cancels: string[] = [];
  readonly reports: { connectorId: string; ticket: string; update?: ProgressReport }[] = [];

  decide(_t: string, query: CallQuery): Promise<ServerAnswer<CallDecision>> {
    return Promise.resolve({
      ok: true,
      value: {
        decision: "allow",
        connector: {
          id: query.connectorId,
          name: "jira",
          url: this.upstreamUrl,
          auth_kind: "none",
        },
        tool: { name: query.tool, pi_name: `mcp__jira__${query.tool}`, model_visible: true },
        input_sha256: sha(query.arguments),
        reason: "risk_read",
        ...(this.ticket === undefined ? {} : { progress: { ticket: this.ticket } }),
      },
    });
  }

  reportProgress(
    _t: string,
    connectorId: string,
    ticket: string,
    update: ProgressReport | undefined,
    call?: CallRef,
  ): Promise<ProgressAnswer> {
    this.reports.push({ connectorId, ticket, ...(update === undefined ? {} : { update }) });
    const at = call === undefined ? -1 : this.cancels.indexOf(JSON.stringify(call));
    if (at >= 0) {
      this.cancels.splice(at, 1);
      return Promise.resolve("ended");
    }
    return Promise.resolve(this.answer);
  }

  cancelCall(_t: string, _c: string, call: CallRef): Promise<boolean> {
    this.cancels.push(JSON.stringify(call));
    return Promise.resolve(true);
  }
}

const fake = new FakeUpstream();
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
    progress: { minIntervalMs: 50, checkEveryMs: 100 },
  });
}

function post(
  a: ReturnType<typeof app>,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Response | Promise<Response> {
  return a.request(
    new Request(`http://proxy/v1/mcp/${CONNECTOR}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token()}`,
        "content-type": "application/json",
        "kaiju-thread-id": THREAD,
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...body }),
      ...(signal === undefined ? {} : { signal }),
    }),
  );
}

const callBody = (id: number) => ({
  id,
  method: "tools/call",
  params: { name: "search", arguments: { q: "x" } },
});

const until = async (check: () => boolean, ms = 3_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 10));
  }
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
beforeEach(async () => {
  // The previous test's session end (best effort, after its answer) lands first.
  await until(() => upstream.pendingDeletes === 0);
  server = new Server();
  server.upstreamUrl = fake.url;
  fake.received.length = 0;
  fake.order.length = 0;
  fake.deletes.length = 0;
  fake.abandoned = 0;
});

describe("progress relay", () => {
  it("relays the upstream's progress to the server, the latest per interval", async () => {
    fake.options = {
      session: true,
      progress: {
        steps: [
          { progress: 1, total: 4, message: "one" },
          { progress: 2, total: 4 },
          { progress: 3, total: 4 },
          { progress: 4, total: 4, message: "four" },
        ],
        stepMs: 10,
        answerAfterMs: 200,
      },
    };
    const res = await post(app(), callBody(1));
    const json = (await res.json()) as { result: { content: { text: string }[] } };
    expect(json.result.content[0]?.text).toBe("done");
    const updates = server.reports.flatMap((r) => (r.update === undefined ? [] : [r.update]));
    expect(server.reports.every((r) => r.ticket === "tkt-1" && r.connectorId === CONNECTOR)).toBe(
      true,
    );
    // Four notifications in ~40 ms at most one per 50 ms: some were replaced by later ones.
    expect(updates.length).toBeGreaterThan(0);
    expect(updates.length).toBeLessThan(4);
    expect(updates.map((u) => u.progress)).toEqual([...updates.map((u) => u.progress)].sort());
    // The newest one always gets through.
    expect(updates.at(-1)).toEqual({ progress: 4, total: 4, message: "four" });
    const params = fake.calls()[0]?.message.params as { _meta?: { progressToken?: unknown } };
    expect(params._meta?.progressToken).toBeDefined();
  });

  it("sends no progressToken and reports nothing without the allow's ticket", async () => {
    server.ticket = undefined;
    fake.options = { session: true, progress: { steps: [{ progress: 1 }] } };
    await (await post(app(), callBody(2))).json();
    const params = fake.calls()[0]?.message.params as { _meta?: { progressToken?: unknown } };
    expect(params._meta?.progressToken).toBeUndefined();
    expect(server.reports).toEqual([]);
  });
});

describe("cancellation", () => {
  const stopped = async (res: Response) => {
    const json = (await res.json()) as {
      result: { isError: boolean; content: { text: string }[] };
    };
    expect(json.result.isError).toBe(true);
    expect(json.result.content[0]?.text).toMatch(/stopped/);
  };
  const cancelledUpstream = async () => {
    await until(() => fake.order.at(-1) === "DELETE");
    const tail = fake.order.slice(fake.order.indexOf("POST tools/call") + 1);
    expect(tail).toEqual(["POST notifications/cancelled", "DELETE"]);
  };

  it("cancels upstream when the server says the run ended", async () => {
    fake.options = { session: true, progress: { steps: [{ progress: 1 }], hold: true } };
    // The run ends once the call reached the upstream (under load the relay's first check could
    // otherwise come before the session even sent tools/call).
    const pending = post(app(), callBody(3));
    await until(() => fake.calls().length === 1);
    server.answer = "ended";
    await stopped(await pending);
    await cancelledUpstream();
  });

  it("cancels upstream on Pi's notifications/cancelled for the call", async () => {
    fake.options = { session: true, progress: { steps: [], hold: true } };
    const a = app();
    const pending = post(a, callBody(4));
    await until(() => fake.calls().length === 1);
    // Another id, or the same id on another thread, cancels nothing.
    expect(
      (await post(a, { method: "notifications/cancelled", params: { requestId: 5 } })).status,
    ).toBe(202);
    // Checked after the real cancel: cancelledUpstream() wants exactly one cancellation upstream.
    const cancel = await post(a, { method: "notifications/cancelled", params: { requestId: 4 } });
    expect(cancel.status).toBe(202);
    await stopped(await pending);
    await cancelledUpstream();
  });

  it("cancels upstream when Pi goes away", async () => {
    fake.options = { session: true, progress: { steps: [], hold: true } };
    const gone = new AbortController();
    const pending = post(app(), callBody(6), gone.signal);
    await until(() => fake.calls().length === 1);
    gone.abort();
    await Promise.resolve(pending).catch(() => undefined);
    await cancelledUpstream();
  });
});

describe("cancel landing on the replica that does not hold the call (KOBE-1023)", () => {
  const stopped = async (res: Response) => {
    const json = (await res.json()) as { result: { isError: boolean } };
    expect(json.result.isError).toBe(true);
  };

  it("reaches the holder through the server, which cancels upstream", async () => {
    fake.options = { session: true, progress: { steps: [], hold: true } };
    const holder = app();
    const other = app();
    const pending = post(holder, callBody(7));
    await until(() => fake.calls().length === 1);
    const cancel = await post(other, {
      method: "notifications/cancelled",
      params: { requestId: 7 },
    });
    expect(cancel.status).toBe(202);
    expect(server.cancels).toHaveLength(1);
    expect(JSON.parse(server.cancels[0] ?? "")).toEqual({ request_id: 7, thread_id: THREAD });
    await stopped(await pending);
    await until(() => fake.order.at(-1) === "DELETE");
    expect(fake.order.slice(-2)).toEqual(["POST notifications/cancelled", "DELETE"]);
    // Consumed: nothing left for a later call with the same id.
    expect(server.cancels).toEqual([]);
  });

  it("does not tell the server when this replica holds the call", async () => {
    fake.options = { session: true, progress: { steps: [], hold: true } };
    const a = app();
    const pending = post(a, callBody(8));
    await until(() => fake.calls().length === 1);
    await post(a, { method: "notifications/cancelled", params: { requestId: 8 } });
    await stopped(await pending);
    expect(server.cancels).toEqual([]);
  });

  it("leaves other calls running", async () => {
    fake.options = { session: true, progress: { steps: [], hold: true } };
    const holder = app();
    const pending = post(holder, callBody(9));
    await until(() => fake.calls().length === 1);
    await post(app(), { method: "notifications/cancelled", params: { requestId: 10 } });
    await post(app(), { method: "notifications/cancelled", params: { requestId: 9 } });
    await stopped(await pending);
    // The cancel for 9 is the sentinel: once its session ended, only it reached the upstream.
    await until(() => fake.order.at(-1) === "DELETE");
    expect(fake.order.slice(fake.order.lastIndexOf("POST tools/call") + 1)).toEqual([
      "POST notifications/cancelled",
      "DELETE",
    ]);
  });
});
