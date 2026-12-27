import { createHash, randomUUID } from "node:crypto";
import { pino } from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withTestLoopback } from "@kaiju/address-policy/testing";
import { waitFor } from "@kaiju/protocol/testing";
import { canonicalJson } from "@kaiju/protocol";
import { generateSessionKeyPair, signSessionToken } from "@kaiju/session-token";
import { createApp } from "./app.js";
import { DEFAULT_LIMITS } from "./config.js";
import { NO_GRANTS } from "./credentials.js";
import { createLimiter } from "./limits.js";
import type {
  CallDecision,
  CallQuery,
  ElicitationAnswer,
  PolicyServer,
  ServerAnswer,
} from "./server-client.js";
import { SdkUpstream } from "./testing/sdk-upstream.js";
import { createUpstreamClient, type UpstreamClient } from "./upstream.js";

/**
 * KOBE-986 (MCP-4) through the sandbox-facing route: Pi calls a tool whose modern-era server asks
 * for the member's input; the proxy hands the request to the server (never to Pi), waits for the
 * answer past the usual upstream deadline, retries the call with it, and Pi gets only the final
 * result. Without the allow's `elicitation`, nothing is declared.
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

type Created = { ticket: string; request: Record<string, unknown>; max_wait_ms: number };

class Server implements Pick<
  PolicyServer,
  "decide" | "reportProgress" | "createElicitation" | "pollElicitation"
> {
  upstreamUrl = "";
  elicitation = true;
  /** What `create` answers; `pending` then answers from `polls` in order. */
  created: ElicitationAnswer = { status: "answered", action: "accept", by: "member", content: {} };
  polls: ElicitationAnswer[] = [];
  readonly asked: Created[] = [];
  readonly polled: string[] = [];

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
        progress: { ticket: "tkt-1" },
        ...(this.elicitation ? { elicitation: { enabled: true as const } } : {}),
      },
    });
  }

  reportProgress(): Promise<"active"> {
    return Promise.resolve("active");
  }

  createElicitation(_t: string, connectorId: string, body: Created): Promise<ElicitationAnswer> {
    expect(connectorId).toBe(CONNECTOR);
    this.asked.push(body);
    return Promise.resolve(this.created);
  }

  pollElicitation(
    _t: string,
    _c: string,
    id: string,
    ticket: string,
    _cancel?: boolean,
  ): Promise<ElicitationAnswer> {
    expect(ticket).toBe("tkt-1");
    this.polled.push(id);
    return Promise.resolve(this.polls.shift() ?? { status: "pending", id, expires_at: "x" });
  }
}

const sdk = new SdkUpstream("modern");
let upstream: UpstreamClient;
let server: Server;

function app(upstreamTimeoutMs = 5_000) {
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
    limits: { ...DEFAULT_LIMITS, upstreamTimeoutMs },
    log: pino({ level: "silent" }),
    progress: { minIntervalMs: 50, checkEveryMs: 100 },
    interactive: { pollMs: 20 },
  });
}

async function call(
  a: ReturnType<typeof app>,
  name = "confirm",
  args: Record<string, unknown> = {},
) {
  const res = await a.request(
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
        params: { name, arguments: args },
      }),
    }),
  );
  return (await res.json()) as { result?: { content: { text: string }[]; isError?: boolean } };
}

const text = (body: Awaited<ReturnType<typeof call>>) => body.result?.content[0]?.text;

beforeAll(async () => {
  await sdk.start();
  upstream = createUpstreamClient({
    policy: {
      allowInsecureHttp: true,
      allowedPorts: [Number(new URL(sdk.url).port)],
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
  await sdk.stop();
});
beforeEach(() => {
  server = new Server();
  server.upstreamUrl = sdk.url;
  sdk.received.length = 0;
  sdk.input.rounds.length = 0;
});

describe("a connector asks the member for input", () => {
  it("relays the request to the server and retries with the member's answer", async () => {
    server.created = { status: "pending", id: randomUUID(), expires_at: "x" };
    server.polls = [
      { status: "pending", id: "p", expires_at: "x" },
      { status: "answered", action: "accept", by: "member", content: { ok: true } },
    ];
    const body = await call(app());
    expect(text(body)).toBe('answer:accept:{"ok":true}');
    expect(server.asked).toHaveLength(1);
    expect(server.asked[0]).toMatchObject({
      ticket: "tkt-1",
      request: {
        method: "elicitation/create",
        params: expect.objectContaining({ message: "Sure?" }),
      },
    });
    // The member's wait was capped by the call's own time left, minus one upstream round.
    expect(server.asked[0]?.max_wait_ms).toBeGreaterThan(30 * 60_000);
    expect(server.polled).toHaveLength(2);
  });

  it("waits past the usual upstream deadline while the member decides", async () => {
    server.created = { status: "pending", id: randomUUID(), expires_at: "x" };
    let polls = 0;
    server.pollElicitation = (_t, _c, id) => {
      polls += 1;
      return Promise.resolve(
        polls < 40
          ? { status: "pending", id, expires_at: "x" }
          : { status: "answered", action: "decline", by: "member" },
      );
    };
    // 40 polls x 20 ms is well past this 300 ms upstream timeout.
    const body = await call(app(300));
    expect(text(body)).toBe("answer:decline:null");
  });

  it("passes an answer Kaiju gave at once (declined) back upstream", async () => {
    server.created = { status: "answered", action: "decline", by: "kaiju" };
    expect(text(await call(app()))).toBe("answer:decline:null");
    expect(server.polled).toEqual([]);
  });

  it("stops the call when the run ended while the member was asked", async () => {
    server.created = { status: "pending", id: randomUUID(), expires_at: "x" };
    server.polls = [{ status: "ended" }];
    const body = await call(app());
    expect(body.result?.isError).toBe(true);
    expect(text(body)).toContain("stopped");
    expect(sdk.methods().filter((m) => m === "tools/call")).toHaveLength(1);
  });

  it("cancels the card when Pi goes away while the member decides", async () => {
    server.created = { status: "pending", id: randomUUID(), expires_at: "x" };
    const cancels: boolean[] = [];
    server.pollElicitation = (
      _t: string,
      _c: string,
      id: string,
      _ticket: string,
      cancel?: boolean,
    ) => {
      cancels.push(cancel === true);
      return Promise.resolve({ status: "pending", id, expires_at: "x" });
    };
    const gone = new AbortController();
    const pending = app().request(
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
          params: { name: "confirm", arguments: {} },
        }),
        signal: gone.signal,
      }),
    );
    await waitFor(() => cancels.length > 0, "the proxy to poll the card");
    gone.abort();
    await Promise.resolve(pending).catch(() => undefined);
    await waitFor(() => cancels.at(-1) === true, "the cancelling poll");
  });

  it("declines when the server cannot take the request", async () => {
    server.created = { status: "unavailable" };
    expect(text(await call(app()))).toBe("answer:decline:null");
  });

  it("declares nothing when the connector may not ask (EL-2)", async () => {
    server.elicitation = false;
    const body = await call(app());
    expect(body.result?.isError).toBe(true);
    expect(server.asked).toEqual([]);
  });
});
