import { randomUUID } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  SecretBox,
  VIRTUAL_KEY_PURPOSE,
  virtualKeyContext,
  type GatewayPrincipal,
} from "@kaiju/db";
import {
  LOCAL_GATEWAY_PROVIDER,
  PRE_RENAME_LOCAL_GATEWAY_PROVIDER,
  RUN_TOKEN_HEADER,
  SERVER_CALL_AUDIENCE,
  SERVER_CALL_LIMITS,
  SERVER_CALL_RESPONSE_FORMATS,
  SERVER_CALL_TOKEN_HEADER,
  type ServerCallClaims,
} from "@kaiju/protocol";
import {
  generateSessionKeyPair,
  signRunToken,
  signServerCallToken,
  signSessionToken,
  verifySessionToken,
} from "@kaiju/session-token";
import pino from "pino";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { waitFor } from "@kaiju/protocol/testing";
import { createModelGateway } from "./gateway.js";
import { ByteBudget, CallLimiter, RequestRate } from "./limits.js";
import { PrincipalCache } from "./principals.js";
import { ServerCallReplay } from "./server-call.js";
import { hmacEraToken } from "./testing/hmac-era.js";
import { OPEN_GATE, type CallContext, type CallGate, type CallRecord } from "./seams.js";

/**
 * KOBE-234 ac-2: the server-call identity. A title/follow-ups token works only as a server call
 * (its own header, alone, a plain chat completion of its model); it is no sandbox credential, and
 * no sandbox credential works as one. Provider keys never leave Bifrost: the gateway forwards with
 * the member's virtual key, and neither the token nor any `x-bf-*` header crosses.
 */
/** The model-gateway pair: session, run and server-call tokens share it (typ tells them apart). */
const SESSION = generateSessionKeyPair();
const SC_KEY = SESSION.signing;
const RUN_KEY = SESSION.signing;
const box = new SecretBox("v".repeat(40), VIRTUAL_KEY_PURPOSE);
const team = randomUUID();
const user = randomUUID();
const sandbox = randomUUID();
const thread = randomUUID();
const run = randomUUID();
const MODEL = "openai/m";
const logger = pino({ level: "silent" });

const now = () => Math.floor(Date.now() / 1000);

function serverToken(over: Partial<ServerCallClaims> = {}, key = SC_KEY): string {
  return signServerCallToken(key, {
    iss: "kobe-server",
    aud: SERVER_CALL_AUDIENCE,
    purpose: "title",
    team_id: team,
    user_id: user,
    thread_id: thread,
    run_id: run,
    model: MODEL,
    max_output_tokens: 48,
    iat: now() - 1,
    exp: now() + 29,
    jti: randomUUID(),
    ...over,
  });
}

function sessionToken(): string {
  return signSessionToken(
    {
      iss: "kobe-server",
      aud: "kobe.model-gateway",
      sub: sandbox,
      team_id: team,
      user_id: user,
      iat: now() - 10,
      exp: now() + 900,
      jti: randomUUID().replace(/-/g, ""),
    },
    SESSION.signing,
  );
}

function runToken(): string {
  return signRunToken(RUN_KEY, {
    iss: "kobe-server",
    aud: "kobe.model-gateway",
    run_id: run,
    team_id: team,
    sandbox_id: sandbox,
    iat: now() - 1,
    exp: now() + 900,
    jti: randomUUID(),
  }).token;
}

const BODY = {
  model: MODEL,
  messages: [
    { role: "system", content: "Title this conversation in at most six words." },
    { role: "user", content: "How did revenue move by region last quarter?" },
  ],
  max_tokens: 48,
};

interface Hit {
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}
let bifrost: Server;
let bifrostUrl = "";
const hits: Hit[] = [];
let vk = "";

beforeAll(async () => {
  bifrost = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      hits.push({
        path: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString(),
      });
      if (req.headers["x-bf-vk"] !== vk) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ type: "access_not_found" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json", "x-bf-provider-key": "pk-1" });
      if (req.url === "/v1/audio/transcriptions") {
        res.end(
          JSON.stringify({ text: "hello from the mic", usage: { type: "duration", seconds: 3.2 } }),
        );
        return;
      }
      if (req.url === "/v1/embeddings") {
        const vector = Array.from({ length: 768 }, (_, i) => i / 768);
        res.end(
          JSON.stringify({
            object: "list",
            data: [{ object: "embedding", index: 0, embedding: vector }],
            usage: { prompt_tokens: 7, total_tokens: 7 },
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "Revenue by region" } }],
          usage: { prompt_tokens: 30, completion_tokens: 4, total_tokens: 34 },
        }),
      );
    });
  });
  await new Promise<void>((r) => bifrost.listen(0, "127.0.0.1", r));
  bifrostUrl = `http://127.0.0.1:${(bifrost.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => bifrost.close(() => r())));

let principal: GatewayPrincipal;
let loadedSandboxes: (string | undefined)[] = [];
let records: CallRecord[] = [];
let admitted: CallContext[] = [];
let gate: CallGate = OPEN_GATE;
let runMatches = true;
let runChecks: unknown[] = [];
let passRunning = true;
let passChecks: unknown[] = [];
let shim: Server;
let base = "";

beforeEach(async () => {
  hits.length = 0;
  records = [];
  admitted = [];
  loadedSandboxes = [];
  gate = OPEN_GATE;
  runMatches = true;
  runChecks = [];
  passRunning = true;
  passChecks = [];
  vk = `sk-bf-${randomUUID()}`;
  principal = {
    member: true,
    sandbox: "live",
    virtualKey: { id: "vk-id", valueEnc: box.seal(vk, virtualKeyContext(team, user)) },
    enabledModels: [MODEL, "openai/other"],
  };
  const principals = new PrincipalCache(
    {
      load: async (_t, _u, sandboxId) => {
        loadedSandboxes.push(sandboxId);
        return principal;
      },
      requestKey: async () => undefined,
    },
    box,
    { ttlMs: 0 },
  );
  shim = createModelGateway({
    verify: (t) => verifySessionToken(t, "kobe.model-gateway", SESSION.verify),
    principals,
    isRunLeased: async () => true,
    runTokens: { keys: SESSION.verify, isActive: async () => true, require: false },
    serverCalls: {
      keys: SESSION.verify,
      replay: new ServerCallReplay(),
      runMatches: async (c) => {
        runChecks.push(c);
        return runMatches;
      },
      passRunning: async (c) => {
        passChecks.push(c);
        return passRunning;
      },
      limiter: new CallLimiter({ perSandbox: 2, total: 4 }),
      rate: new RequestRate({ burst: 1000, perSecond: 1000 }),
    },
    bifrostUrl,
    limiter: new CallLimiter({ perSandbox: 4, total: 10 }),
    bytes: new ByteBudget({ perSandbox: 1 << 20, total: 1 << 21 }),
    rate: new RequestRate({ burst: 1000, perSecond: 1000 }),
    gate: {
      admit: (c) => {
        admitted.push(c);
        return gate.admit(c);
      },
    },
    sink: { record: (r) => records.push(r) },
    onBifrostForgotKey: () => undefined,
    logger,
    settings: { maxBodyBytes: 1 << 20, idleTimeoutMs: 5_000 },
    ready: () => true,
  });
  await new Promise<void>((r) => shim.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(shim.address() as AddressInfo).port}`;
});
afterEach(async () => {
  shim.closeAllConnections();
  await new Promise<void>((r) => shim.close(() => r()));
});

async function post(path: string, headers: Record<string, string>, body: unknown = BODY) {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  const code = (() => {
    try {
      const e = (JSON.parse(text) as { error?: { code?: string; type?: string } }).error;
      return e?.code ?? e?.type; // Anthropic-shaped errors name the code `type`
    } catch {
      return undefined;
    }
  })();
  return { status: res.status, headers: res.headers, text, code };
}
const asServer = (t = serverToken()) => ({ [SERVER_CALL_TOKEN_HEADER]: t });

describe("server calls: accepted (KOBE-234)", () => {
  it("takes a server built before the rename's x-kobe-server-call (KOBE-749, one release)", async () => {
    const r = await post("/v1/chat/completions", { "x-kobe-server-call": serverToken() });
    expect(r.status).toBe(200);
    expect(hits[0]?.headers["x-kobe-server-call"]).toBeUndefined();
    expect(hits[0]?.headers["x-bf-vk"]).toBe(vk);
  });

  it("forwards a title call with the member's virtual key; keys and token stay gateway-side", async () => {
    const r = await post("/v1/chat/completions", asServer());
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text).choices[0].message.content).toBe("Revenue by region");
    // Bifrost's own headers (which could name provider keys) never come back.
    expect([...r.headers.keys()].filter((h) => h.startsWith("x-bf-"))).toEqual([]);
    expect(hits).toHaveLength(1);
    const hit = hits[0];
    expect(hit?.headers["x-bf-vk"]).toBe(vk);
    expect(hit?.headers[SERVER_CALL_TOKEN_HEADER]).toBeUndefined();
    expect(hit?.headers.authorization).toBeUndefined();
    expect(JSON.parse(hit?.body ?? "{}")).toEqual(BODY);
    // No sandbox: the principal is loaded without one; the triggering run attributes the call.
    expect(loadedSandboxes).toEqual([undefined]);
    expect(admitted[0]).toMatchObject({
      teamId: team,
      userId: user,
      sandboxId: undefined,
      runId: run,
      purpose: "title",
      model: MODEL,
      outputAllowance: 48,
    });
    await expect.poll(() => records.length).toBe(1);
    expect(records[0]).toMatchObject({
      purpose: "title",
      sandboxId: undefined,
      runId: run,
      status: 200,
      usage: { source: "reported", counts: { input: 30, output: 4 } },
    });
  });

  it("does not depend on a sandbox: a member whose sandbox is gone can still be titled", async () => {
    principal = { ...principal, sandbox: "revoked" };
    expect((await post("/v1/chat/completions", asServer())).status).toBe(200);
  });

  it("runs the call through the budget gate (a refusal there is final)", async () => {
    gate = {
      admit: async () => ({
        ok: false,
        status: 402,
        code: "budget_soft_limit",
        message: "skipped",
      }),
    };
    const r = await post("/v1/chat/completions", asServer(serverToken({ purpose: "followups" })));
    expect([r.status, r.code]).toEqual([402, "budget_soft_limit"]);
    expect(hits).toEqual([]);
  });
});

describe("server calls: Smart Starters (KOBE-894)", () => {
  /** A Workspace's refresh: no run triggered it, so the token names no thread or run. */
  const startersToken = () =>
    serverToken({
      purpose: "smart_starters",
      thread_id: undefined,
      run_id: undefined,
      max_output_tokens: 1024,
    });
  const body = {
    model: MODEL,
    messages: [
      { role: "system", content: "Write generic conversation starters as JSON." },
      { role: "user", content: "Topic 1: weekly sales summary" },
    ],
    max_tokens: 1024,
    temperature: 0.2,
  };

  it("forwards without a run check and records the call with no run", async () => {
    const r = await post("/v1/chat/completions", asServer(startersToken()), body);
    expect(r.status).toBe(200);
    expect(runChecks).toEqual([]);
    expect(admitted[0]).toMatchObject({ purpose: "smart_starters", runId: undefined });
    await expect.poll(() => records.length).toBe(1);
    expect(records[0]).toMatchObject({ purpose: "smart_starters", runId: undefined, status: 200 });
  });
});

describe("server calls: the skill builder's trigger test (KOBE-964)", () => {
  const triggerToken = () =>
    serverToken({
      purpose: "skill_trigger_test",
      thread_id: undefined,
      run_id: undefined,
      max_output_tokens: 1536,
    });
  const triggerBody = {
    model: MODEL,
    messages: [
      { role: "system", content: "Decide which requests would load this skill." },
      { role: "user", content: "1. Make the quarterly sales report." },
    ],
    max_tokens: 1536,
    temperature: 0,
  };

  it("forwards without a run check and records the call under the member with no run", async () => {
    const r = await post("/v1/chat/completions", asServer(triggerToken()), triggerBody);
    expect(r.status).toBe(200);
    expect(runChecks).toEqual([]);
    expect(admitted[0]).toMatchObject({
      userId: user,
      runId: undefined,
      purpose: "skill_trigger_test",
    });
    await expect.poll(() => records.length).toBe(1);
    expect(records[0]).toMatchObject({ purpose: "skill_trigger_test", runId: undefined });
  });
});

describe("server calls: the Agent builder's dry run (KOBE-1034)", () => {
  it("forwards without a run check and records the call under the member with no run", async () => {
    const token = serverToken({
      purpose: "agent_dry_run",
      thread_id: undefined,
      run_id: undefined,
      max_output_tokens: 1024,
    });
    const r = await post("/v1/chat/completions", asServer(token), {
      model: MODEL,
      messages: [
        { role: "system", content: "List the tool calls the agent would make." },
        { role: "user", content: "Tidy my notes." },
      ],
      max_tokens: 1024,
      temperature: 0,
    });
    expect(r.status).toBe(200);
    expect(runChecks).toEqual([]);
    expect(admitted[0]).toMatchObject({ userId: user, runId: undefined, purpose: "agent_dry_run" });
    await expect.poll(() => records.length).toBe(1);
    expect(records[0]).toMatchObject({ purpose: "agent_dry_run", runId: undefined });
  });
});

describe("server calls: the skill manifest (KOBE-564)", () => {
  /** A member's own call: the token names no thread or run by contract. */
  const manifestToken = (over: Partial<ServerCallClaims> = {}) =>
    serverToken({
      purpose: "skill_manifest",
      thread_id: undefined,
      run_id: undefined,
      max_output_tokens: 1024,
      ...over,
    });
  const manifestBody = {
    model: MODEL,
    messages: [
      { role: "system", content: "Write the registry metadata of a skill as one JSON object." },
      { role: "user", content: "---\nname: sales-report\ndescription: Quarterly sales.\n---\n" },
    ],
    max_tokens: 1024,
    temperature: 0.2,
  };

  it("forwards without a run check and records the call under the member with no run", async () => {
    const r = await post("/v1/chat/completions", asServer(manifestToken()), manifestBody);
    expect(r.status).toBe(200);
    expect(hits[0]?.headers["x-bf-vk"]).toBe(vk);
    expect(loadedSandboxes).toEqual([undefined]);
    // Nothing to check against the record: the token names no run (the member is the identity).
    expect(runChecks).toEqual([]);
    expect(admitted[0]).toMatchObject({
      teamId: team,
      userId: user,
      sandboxId: undefined,
      runId: undefined,
      purpose: "skill_manifest",
      outputAllowance: 1024,
    });
    await expect.poll(() => records.length).toBe(1);
    expect(records[0]).toMatchObject({
      purpose: "skill_manifest",
      sandboxId: undefined,
      runId: undefined,
      status: 200,
    });
  });

  it("a manifest token cannot name a run, and a run-bound token cannot drop its run", () => {
    expect(() => manifestToken({ run_id: run, thread_id: thread })).toThrow();
    expect(() => serverToken({ run_id: undefined, thread_id: undefined })).toThrow();
    expect(() =>
      manifestToken({
        max_output_tokens: SERVER_CALL_LIMITS.skill_manifest.reasoning_max_output_tokens + 1,
      }),
    ).toThrow();
  });

  it("keeps the purpose's own caps: a long SKILL.md fits, more than that does not", async () => {
    const long = { ...manifestBody, messages: [{ role: "user", content: "x".repeat(110_000) }] };
    expect((await post("/v1/chat/completions", asServer(manifestToken()), long)).status).toBe(200);
    const over = {
      ...manifestBody,
      messages: [
        {
          role: "user",
          content: "x".repeat(SERVER_CALL_LIMITS.skill_manifest.max_message_chars + 1),
        },
      ],
    };
    const r = await post("/v1/chat/completions", asServer(manifestToken()), over);
    expect([r.status, r.code]).toEqual([400, "server_call_body_refused"]);
    // Still a plain chat completion of the token's model.
    const tools = { ...manifestBody, tools: [{ type: "function", function: { name: "x" } }] };
    expect((await post("/v1/chat/completions", asServer(manifestToken()), tools)).code).toBe(
      "server_call_body_refused",
    );
  });
});

describe("server calls: memory embeddings (KOBE-409 ac-3)", () => {
  const EMBED_MODEL = "openai/other";
  const embedToken = (over: Partial<ServerCallClaims> = {}) =>
    serverToken({
      purpose: "memory_embed",
      thread_id: undefined,
      run_id: undefined,
      model: EMBED_MODEL,
      max_output_tokens: 1,
      ...over,
    });
  const embedBody = { model: EMBED_MODEL, input: ["Fiscal year starts in April"] };

  it("forwards an embedding call with the member's key, no output charged, input as reported", async () => {
    const r = await post("/v1/embeddings", asServer(embedToken()), embedBody);
    expect(r.status).toBe(200);
    expect(hits[0]?.path).toBe("/v1/embeddings");
    expect(hits[0]?.headers["x-bf-vk"]).toBe(vk);
    expect(hits[0]?.headers[SERVER_CALL_TOKEN_HEADER]).toBeUndefined();
    expect(runChecks).toEqual([]);
    expect(admitted[0]).toMatchObject({
      teamId: team,
      userId: user,
      runId: undefined,
      purpose: "memory_embed",
      outputAllowance: 0,
    });
    await expect.poll(() => records.length).toBe(1);
    expect(records[0]).toMatchObject({
      purpose: "memory_embed",
      runId: undefined,
      sandboxId: undefined,
      usage: { source: "reported", counts: { input: 7, output: 0 } },
    });
  });

  it("records the run a query embedding names after a live-run check (not terminal-failed)", async () => {
    const r = await post(
      "/v1/embeddings",
      asServer(embedToken({ run_id: run, thread_id: thread })),
      embedBody,
    );
    expect(r.status).toBe(200);
    expect(runChecks).toEqual([
      { teamId: team, runId: run, threadId: thread, userId: user, live: true },
    ]);
    await expect.poll(() => records.length).toBe(1);
    expect(records[0]).toMatchObject({ purpose: "memory_embed", runId: run });
  });

  it("refuses a query embedding whose run is not a live run of that member (403)", async () => {
    runMatches = false;
    const r = await post(
      "/v1/embeddings",
      asServer(embedToken({ run_id: run, thread_id: thread })),
      embedBody,
    );
    expect(r.status).toBe(403);
    expect(hits).toHaveLength(0);
  });

  it("takes the Site embedding model although no Workspace enabled it (the VK still decides)", async () => {
    const model = "kaiju-local/nomic-embed-text";
    const r = await post("/v1/embeddings", asServer(embedToken({ model })), {
      model,
      input: "Fiscal year starts in April",
    });
    expect(r.status).toBe(200);
    expect(hits[0]?.path).toBe("/v1/embeddings");
  });

  it("refuses a sandbox on the embeddings route: session token, run token, API key (404)", async () => {
    for (const headers of [
      { authorization: `Bearer ${sessionToken()}` },
      { authorization: `Bearer ${sessionToken()}`, [RUN_TOKEN_HEADER]: runToken() },
      { "x-api-key": sessionToken() },
    ]) {
      const r = await post("/v1/embeddings", headers, embedBody);
      expect(r.status).toBe(404);
    }
    expect(hits).toEqual([]);
  });

  it("refuses any other purpose on the embeddings route, and memory_embed on the chat route", async () => {
    const title = await post("/v1/embeddings", asServer(), embedBody);
    expect([title.status, title.code]).toEqual([403, "server_call_route_refused"]);
    const chat = await post("/v1/chat/completions", asServer(embedToken()), {
      ...BODY,
      model: EMBED_MODEL,
    });
    expect([chat.status, chat.code]).toEqual([403, "server_call_route_refused"]);
    expect(hits).toEqual([]);
  });

  it("allows only the contract's body naming the token's model", async () => {
    const bad = async (body: unknown, token = embedToken()) =>
      (await post("/v1/embeddings", asServer(token), body)).code;
    expect(await bad({ ...embedBody, dimensions: 256 })).toBe("server_call_body_refused");
    expect(await bad({ ...embedBody, model: MODEL })).toBe("server_call_body_refused");
    expect(await bad({ model: EMBED_MODEL, input: Array(65).fill("x") })).toBe(
      "server_call_body_refused",
    );
    expect(hits).toEqual([]);
  });
});

describe("server calls: dictation (KOBE-1070)", () => {
  const STT = "openai/whisper-1";
  const sttToken = (over: Partial<ServerCallClaims> = {}) =>
    serverToken({
      purpose: "dictation",
      thread_id: undefined,
      run_id: undefined,
      model: STT,
      max_output_tokens: 2048,
      ...over,
    });
  const audio = Buffer.from("fake-opus-bytes-".repeat(100));
  const sttBody = {
    model: STT,
    audio_base64: audio.toString("base64"),
    mime_type: "audio/webm",
    duration_ms: 3000,
    language: "en-GB",
  };
  const PATH = "/v1/audio/transcriptions";

  it("forwards Bifrost a multipart transcription with the member's key; records audio and kind", async () => {
    const r = await post(PATH, asServer(sttToken()), sttBody);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text)).toMatchObject({ text: "hello from the mic" });
    const hit = hits[0];
    expect(hit?.path).toBe(PATH);
    expect(hit?.headers["x-bf-vk"]).toBe(vk);
    expect(hit?.headers[SERVER_CALL_TOKEN_HEADER]).toBeUndefined();
    expect(hit?.headers["content-type"]).toMatch(/^multipart\/form-data; boundary=kaiju-/);
    expect(hit?.body).toContain('name="model"\r\n\r\nopenai/whisper-1');
    expect(hit?.body).toContain('name="response_format"\r\n\r\njson');
    expect(hit?.body).toContain('name="language"\r\n\r\nen');
    expect(hit?.body).toContain('filename="dictation.webm"');
    expect(hit?.body).toContain(audio.toString());
    // No run checked; the Site's model needs no Workspace enablement; no tokens from the bytes.
    expect(runChecks).toEqual([]);
    expect(admitted[0]).toMatchObject({
      purpose: "dictation",
      runId: undefined,
      model: STT,
      audioAllowanceMs: 120_000,
      inputEstimate: 3000,
      outputAllowance: 2048,
    });
    await expect.poll(() => records.length).toBe(1);
    expect(records[0]).toMatchObject({
      purpose: "dictation",
      sandboxId: undefined,
      runId: undefined,
      usage: { source: "reported", audioMs: 3200, counts: { input: 0 } },
    });
  });

  it("refuses a sandbox on the transcription route (404) and any other purpose there (403)", async () => {
    for (const headers of [
      { authorization: `Bearer ${sessionToken()}` },
      { authorization: `Bearer ${sessionToken()}`, [RUN_TOKEN_HEADER]: runToken() },
    ]) {
      expect((await post(PATH, headers, sttBody)).status).toBe(404);
    }
    const title = await post(PATH, asServer(), sttBody);
    expect([title.status, title.code]).toEqual([403, "server_call_route_refused"]);
    const chat = await post("/v1/chat/completions", asServer(sttToken()), { ...BODY, model: STT });
    expect([chat.status, chat.code]).toEqual([403, "server_call_route_refused"]);
    expect(hits).toEqual([]);
  });

  it("allows only the contract's body naming the token's model", async () => {
    const bad = async (body: unknown) => (await post(PATH, asServer(sttToken()), body)).code;
    expect(await bad({ ...sttBody, model: MODEL })).toBe("server_call_body_refused");
    expect(await bad({ ...sttBody, mime_type: "audio/wav" })).toBe("server_call_body_refused");
    expect(await bad({ ...sttBody, prompt: "say something else" })).toBe(
      "server_call_body_refused",
    );
    expect(await bad({ ...sttBody, duration_ms: 121_000 })).toBe("server_call_body_refused");
    expect(hits).toEqual([]);
  });
});

describe("server calls: the eval judge (KOBE-326 ac-2)", () => {
  const judgeToken = (over: Partial<ServerCallClaims> = {}) =>
    serverToken({ purpose: "eval_judge", max_output_tokens: 512, ...over });
  const judgeBody = (content: string, extra: object = {}) => ({
    model: MODEL,
    messages: [
      { role: "system", content: "You grade one run of an AI agent against a rubric." },
      { role: "user", content },
    ],
    max_tokens: 512,
    temperature: 0,
    ...extra,
  });

  it("forwards a judge call, larger than an epilogue's, and records it as eval_judge under the token's identity", async () => {
    const data = "x".repeat(100_000);
    const body = judgeBody(data, { response_format: SERVER_CALL_RESPONSE_FORMATS.eval_judge });
    const r = await post("/v1/chat/completions", asServer(judgeToken()), body);
    expect(r.status).toBe(200);
    expect(JSON.parse(hits[0]?.body ?? "{}")).toEqual(body);
    expect(hits[0]?.headers["x-bf-vk"]).toBe(vk);
    expect(loadedSandboxes).toEqual([undefined]);
    expect(runChecks).toEqual([{ teamId: team, runId: run, threadId: thread, userId: user }]);
    await expect.poll(() => records.length).toBe(1);
    // The ledger row: the token's member, run and purpose; no sandbox (gateway identity).
    expect(records[0]).toMatchObject({
      purpose: "eval_judge",
      teamId: team,
      userId: user,
      sandboxId: undefined,
      runId: run,
      model: MODEL,
      status: 200,
    });
  });

  it("takes only the judge's own response format, and no epilogue call takes one", async () => {
    const format = SERVER_CALL_RESPONSE_FORMATS.eval_judge;
    const title = await post("/v1/chat/completions", asServer(), {
      ...BODY,
      response_format: format,
    });
    expect([title.status, title.code]).toEqual([400, "server_call_body_refused"]);
    const other = await post(
      "/v1/chat/completions",
      asServer(judgeToken()),
      judgeBody("data", {
        response_format: {
          ...format,
          json_schema: { ...format.json_schema, schema: { type: "object" } },
        },
      }),
    );
    expect([other.status, other.code]).toEqual([400, "server_call_body_refused"]);
    expect(hits).toEqual([]);
  });

  it("pins the judge's temperature to 0 (review L4)", async () => {
    for (const temperature of [0.2, 1, undefined]) {
      const r = await post(
        "/v1/chat/completions",
        asServer(judgeToken()),
        judgeBody("data", { temperature }),
      );
      expect([r.status, r.code], String(temperature)).toEqual([400, "server_call_body_refused"]);
    }
    expect(hits).toEqual([]);
    expect(
      (await post("/v1/chat/completions", asServer(judgeToken()), judgeBody("d"))).status,
    ).toBe(200);
  });

  it("keeps the epilogue's message cap for titles, and the judge's own above it", async () => {
    const long = "x".repeat(SERVER_CALL_LIMITS.title.max_message_chars + 1);
    const title = await post("/v1/chat/completions", asServer(), {
      ...BODY,
      messages: [{ role: "user", content: long }],
    });
    expect([title.status, title.code]).toEqual([400, "server_call_body_refused"]);
    const judge = await post("/v1/chat/completions", asServer(judgeToken()), judgeBody(long));
    expect(judge.status).toBe(200);
    expect(() => judgeToken({ max_output_tokens: 513 })).not.toThrow();
    const over = await post(
      "/v1/chat/completions",
      asServer(judgeToken({ max_output_tokens: 513 })),
      judgeBody("data", { max_tokens: 513 }),
    );
    expect([over.status, over.code]).toEqual([400, "server_call_body_refused"]);
  });
});

describe("server calls: the learning pass (KOBE-391)", () => {
  const pass = randomUUID();
  const learnToken = (over: Partial<ServerCallClaims> = {}) =>
    serverToken({ purpose: "memory_learn", pass_id: pass, max_output_tokens: 8192, ...over });
  const learnBody = (extra: object = {}) => ({
    model: MODEL,
    messages: [
      { role: "system", content: "Extract durable facts and preferences as candidates." },
      { role: "user", content: "the thread up to its leaf" },
    ],
    max_tokens: 8192,
    temperature: 0,
    response_format: SERVER_CALL_RESPONSE_FORMATS.memory_learn,
    ...extra,
  });
  const authorCheck = {
    teamId: team,
    runId: run,
    threadId: thread,
    userId: user,
    authorOnly: true,
  };
  const passCheck = { teamId: team, passId: pass, threadId: thread, userId: user };

  // ac-3, whatever the usage kinds: the route check comes before the purpose's.
  it("refuses /v1/embeddings and every other route to a learning token", async () => {
    for (const path of ["/v1/embeddings", "/v1/responses", "/anthropic/v1/messages"]) {
      const r = await post(path, asServer(learnToken()), { model: MODEL, input: "x" });
      expect([r.status, r.code], path).toEqual([403, "server_call_route_refused"]);
    }
    expect(hits).toEqual([]);
  });

  it("a token never outlives 30 s, and an expired one is refused", async () => {
    expect(() => learnToken({ iat: now(), exp: now() + 31 })).toThrow();
    const expired = learnToken({ iat: now() - 31, exp: now() - 1 });
    const r = await post("/v1/chat/completions", asServer(expired), learnBody());
    expect([r.status, r.code]).toEqual([401, "invalid_server_call_token"]);
    expect(hits).toEqual([]);
  });

  it("no sandbox or run token can make a learning call (ac-2)", async () => {
    for (const t of [sessionToken(), runToken()]) {
      const r = await post("/v1/chat/completions", asServer(t), learnBody());
      expect([r.status, r.code]).toEqual([401, "invalid_server_call_token"]);
    }
    for (const extra of [
      { authorization: `Bearer ${sessionToken()}` },
      { [RUN_TOKEN_HEADER]: runToken() },
    ]) {
      const r = await post(
        "/v1/chat/completions",
        { ...asServer(learnToken()), ...extra },
        learnBody(),
      );
      expect([r.status, r.code]).toEqual([400, "ambiguous_credentials"]);
    }
    expect(hits).toEqual([]);
  });

  it("forwards an extractor call, checks the run against the thread's author, records memory_learn", async () => {
    const body = learnBody();
    const r = await post("/v1/chat/completions", asServer(learnToken()), body);
    expect(r.status).toBe(200);
    expect(JSON.parse(hits[0]?.body ?? "{}")).toEqual(body);
    expect(runChecks).toEqual([authorCheck]);
    expect(passChecks).toEqual([passCheck]);
    expect(admitted.at(-1)).toMatchObject({ purpose: "memory_learn", outputAllowance: 8192 });
    await expect.poll(() => records.length).toBe(1);
    expect(records[0]).toMatchObject({
      purpose: "memory_learn",
      teamId: team,
      userId: user,
      sandboxId: undefined,
      runId: run,
      model: MODEL,
    });
  });

  it("refuses a run that is not the author's (a shared thread's other member) (ac-2)", async () => {
    runMatches = false;
    const r = await post("/v1/chat/completions", asServer(learnToken()), learnBody());
    expect([r.status, r.code]).toEqual([403, "server_call_run_mismatch"]);
    expect(runChecks).toEqual([authorCheck]);
    expect(passChecks).toEqual([]);
    expect(hits).toEqual([]);
  });

  it("refuses a token whose pass is not running on this thread for this member", async () => {
    passRunning = false;
    const r = await post("/v1/chat/completions", asServer(learnToken()), learnBody());
    expect([r.status, r.code]).toEqual([403, "server_call_pass_mismatch"]);
    expect(passChecks).toEqual([passCheck]);
    expect(admitted).toEqual([]);
    expect(hits).toEqual([]);
  });

  it("refuses a model other than the token's, or one the Workspace has not enabled (no fallback)", async () => {
    const other = await post(
      "/v1/chat/completions",
      asServer(learnToken()),
      learnBody({ model: "openai/other" }),
    );
    expect([other.status, other.code]).toEqual([400, "server_call_body_refused"]);
    principal = { ...principal, enabledModels: ["openai/other"] };
    const disabled = await post("/v1/chat/completions", asServer(learnToken()), learnBody());
    expect([disabled.status, disabled.code]).toEqual([403, "model_not_enabled"]);
    expect(hits).toEqual([]);
  });

  it("clamps the output to the model's catalog maxOutputTokens", async () => {
    principal = { ...principal, outputCaps: { [MODEL]: 4096 } };
    const over = await post("/v1/chat/completions", asServer(learnToken()), learnBody());
    expect([over.status, over.code]).toEqual([400, "server_call_body_refused"]);
    const ok = await post(
      "/v1/chat/completions",
      asServer(learnToken({ max_output_tokens: 4096 })),
      learnBody({ max_tokens: 4096 }),
    );
    expect(ok.status).toBe(200);
    expect(hits).toHaveLength(1);
  });

  it("refuses a body over 384 KiB though its message is within 300,000 characters", async () => {
    const wide = "é".repeat(200_000);
    const r = await post(
      "/v1/chat/completions",
      asServer(learnToken()),
      learnBody({ messages: [{ role: "user", content: wide }] }),
    );
    expect(r.status).toBe(413);
    expect(hits).toEqual([]);
  });

  it("refuses at 100 % of a budget line (402, final)", async () => {
    gate = {
      admit: async () => ({
        ok: false,
        status: 402,
        code: "budget_exhausted",
        message: "used up",
      }),
    };
    const r = await post("/v1/chat/completions", asServer(learnToken()), learnBody());
    expect([r.status, r.code]).toEqual([402, "budget_exhausted"]);
    expect(admitted.at(-1)).toMatchObject({ purpose: "memory_learn" });
    expect(hits).toEqual([]);
  });
});

describe("server calls: refused (KOBE-234 ac-2)", () => {
  it("a server-call token is no sandbox credential (API-key headers or the run-token header)", async () => {
    const t = serverToken();
    for (const headers of [
      { authorization: `Bearer ${t}` },
      { "x-api-key": t },
      { authorization: `Bearer ${sessionToken()}`, [RUN_TOKEN_HEADER]: t },
    ]) {
      const r = await post("/v1/chat/completions", headers);
      expect(r.status, JSON.stringify(Object.keys(headers))).toBe(401);
      expect(["invalid_session_token", "invalid_run_token"]).toContain(r.code);
    }
    expect(hits).toEqual([]);
  });

  it("no sandbox credential is a server-call token (session token, run token, forged key)", async () => {
    const wrongKey = serverToken({}, generateSessionKeyPair().signing);
    const claims = JSON.parse(
      Buffer.from(serverToken().split(".")[1] ?? "", "base64url").toString(),
    ) as unknown;
    // KOBE-521: the retired HMAC format, even with valid claims, is refused.
    const hmacEra = hmacEraToken("server-call", claims, "m".repeat(40));
    for (const t of [sessionToken(), runToken(), wrongKey, hmacEra, "ksc1.e30.x"]) {
      const r = await post("/v1/chat/completions", asServer(t));
      expect([r.status, r.code]).toEqual([401, "invalid_server_call_token"]);
    }
    expect(hits).toEqual([]);
  });

  it("refuses a server-call token next to any sandbox credential", async () => {
    for (const extra of [
      { authorization: `Bearer ${sessionToken()}` },
      { "x-goog-api-key": "k" },
      { [RUN_TOKEN_HEADER]: runToken() },
      { "x-kaiju-run-id": run },
    ]) {
      const r = await post("/v1/chat/completions", { ...asServer(), ...extra });
      expect([r.status, r.code]).toEqual([400, "ambiguous_credentials"]);
    }
    const r = await post("/v1/chat/completions?key=k", asServer());
    expect([r.status, r.code]).toEqual([400, "ambiguous_credentials"]);
    expect(hits).toEqual([]);
  });

  it("refuses an expired token and a replay of a used one", async () => {
    const expired = serverToken({ iat: now() - 20, exp: now() - 1 });
    expect((await post("/v1/chat/completions", asServer(expired))).code).toBe(
      "invalid_server_call_token",
    );
    const once = serverToken();
    expect((await post("/v1/chat/completions", asServer(once))).status).toBe(200);
    const again = await post("/v1/chat/completions", asServer(once));
    expect([again.status, again.code]).toEqual([401, "server_call_token_replayed"]);
    expect(hits).toHaveLength(1);
  });

  it("allows only a plain chat completion: no tools, streaming, other routes or shapes", async () => {
    const refusedBodies: unknown[] = [
      { ...BODY, tools: [{ type: "function", function: { name: "shell" } }] },
      { ...BODY, tool_choice: "auto" },
      { ...BODY, messages: [{ role: "tool", content: "x", tool_call_id: "1" }] },
      { ...BODY, stream: true },
      { ...BODY, n: 2 },
      { ...BODY, max_tokens: undefined },
      { ...BODY, messages: [{ role: "user", content: [{ type: "image_url" }] }] },
      "not json",
    ];
    for (const body of refusedBodies) {
      const r = await post("/v1/chat/completions", asServer(), body);
      expect([r.status, r.code], JSON.stringify(body)).toEqual([400, "server_call_body_refused"]);
    }
    for (const path of ["/v1/responses", "/anthropic/v1/messages"]) {
      const r = await post(path, asServer());
      expect([r.status, r.code]).toEqual([403, "server_call_route_refused"]);
    }
    expect(hits).toEqual([]);
  });

  it("allows only the token's model, within its output cap, and only if the team enabled it", async () => {
    const other = await post("/v1/chat/completions", asServer(), {
      ...BODY,
      model: "openai/other",
    });
    expect([other.status, other.code]).toEqual([400, "server_call_body_refused"]);
    const over = await post("/v1/chat/completions", asServer(), { ...BODY, max_tokens: 49 });
    expect([over.status, over.code]).toEqual([400, "server_call_body_refused"]);
    principal = { ...principal, enabledModels: ["openai/other"] };
    const disabled = await post("/v1/chat/completions", asServer());
    expect([disabled.status, disabled.code]).toEqual([403, "model_not_enabled"]);
    expect(hits).toEqual([]);
  });

  it("gives the reasoning headroom and an effort only to a catalog reasoning model (KOBE-219 H1)", async () => {
    const big = SERVER_CALL_LIMITS.title.reasoning_max_output_tokens;
    const reasoningBody = { ...BODY, max_tokens: big, reasoning_effort: "low" };
    const token = () => serverToken({ max_output_tokens: big });
    // Not marked as reasoning: neither the larger cap nor the field, whatever the token says.
    const plainBig = await post("/v1/chat/completions", asServer(token()), {
      ...BODY,
      max_tokens: big,
    });
    expect([plainBig.status, plainBig.code]).toEqual([400, "server_call_body_refused"]);
    const plainEffort = await post("/v1/chat/completions", asServer(), {
      ...BODY,
      reasoning_effort: "low",
    });
    expect([plainEffort.status, plainEffort.code]).toEqual([400, "server_call_body_refused"]);
    expect(hits).toEqual([]);
    // Marked: both pass, the allowance is the larger cap, and nothing above it.
    principal = { ...principal, reasoningModels: [MODEL] };
    const ok = await post("/v1/chat/completions", asServer(token()), reasoningBody);
    expect(ok.status).toBe(200);
    expect(JSON.parse(hits[0]?.body ?? "{}")).toEqual(reasoningBody);
    expect(admitted.at(-1)).toMatchObject({ outputAllowance: big });
    expect(() => serverToken({ max_output_tokens: big + 1 })).toThrow();
  });

  it("refuses a token whose run is not a completed run of its thread and member (review L1)", async () => {
    runMatches = false;
    const r = await post("/v1/chat/completions", asServer());
    expect([r.status, r.code]).toEqual([403, "server_call_run_mismatch"]);
    expect(runChecks).toEqual([{ teamId: team, runId: run, threadId: thread, userId: user }]);
    expect(hits).toEqual([]);
  });

  it("refuses a body over the server-call limit (64 KiB)", async () => {
    const big = { ...BODY, messages: [{ role: "user", content: "x".repeat(70_000) }] };
    const r = await post("/v1/chat/completions", asServer(), big);
    expect(r.status).toBe(413);
    expect(hits).toEqual([]);
  });

  it("refuses a member who left the team", async () => {
    principal = { ...principal, member: false };
    const r = await post("/v1/chat/completions", asServer());
    expect([r.status, r.code]).toEqual([401, "session_revoked"]);
  });
});

describe("ServerCallReplay", () => {
  it("allows a jti once, forgets it after expiry, and fails closed when full", () => {
    const replay = new ServerCallReplay(2);
    expect(replay.claim("a", 100, 50)).toBe(true);
    expect(replay.claim("a", 100, 60)).toBe(false);
    expect(replay.claim("b", 100, 60)).toBe(true);
    // Full of live entries: refused rather than forgetting one.
    expect(replay.claim("c", 100, 60)).toBe(false);
    // Once they expired, room again (and "a" is not a replay any more: its token has expired).
    expect(replay.claim("c", 200, 100)).toBe(true);
  });
});

describe("server calls: their own limits (review L4)", () => {
  it("a team's busy sandboxes do not use up the server calls' concurrency, and vice versa", async () => {
    // The sandbox limiter is per sandbox (4 here); server calls have their own per-team limiter (2).
    // Two slow server calls hold both server slots; a third is refused, while a sandbox call passes.
    // The first two admissions (the slow server calls) wait for `release`; later ones pass.
    let admitted = 0;
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    gate = {
      admit: async () => {
        admitted += 1;
        if (admitted <= 2) await held;
        return { ok: true };
      },
    };
    const slow = [
      post("/v1/chat/completions", asServer()),
      post("/v1/chat/completions", asServer()),
    ];
    await waitFor(() => admitted === 2, "both slow server calls to hold their slots");
    const third = await post("/v1/chat/completions", asServer());
    expect([third.status, third.code]).toEqual([429, "too_many_concurrent_calls"]);
    const sandboxCall = post(
      "/v1/chat/completions",
      { authorization: `Bearer ${sessionToken()}` },
      { model: MODEL, messages: [] },
    );
    expect((await sandboxCall).status).toBe(200);
    release();
    expect((await Promise.all(slow)).map((r) => r.status)).toEqual([200, 200]);
  });
});

describe("pre-rename model ids during the upgrade (KOBE-828)", () => {
  // A server, gateway or sandbox of the previous release names the in-cluster models by their old
  // provider name; the gateway checks, prices and records the model it names now, and forwards
  // the body as sent (the sync keeps the old provider name in Bifrost for one release).
  const OLD_EMBED = `${PRE_RENAME_LOCAL_GATEWAY_PROVIDER}/nomic-embed-text`;
  const NEW_EMBED = `${LOCAL_GATEWAY_PROVIDER}/nomic-embed-text`;
  const OLD_CHAT = `${PRE_RENAME_LOCAL_GATEWAY_PROVIDER}/qwen3`;
  const NEW_CHAT = `${LOCAL_GATEWAY_PROVIDER}/qwen3`;
  const sandboxCall = (model: string) =>
    post("/v1/chat/completions", { authorization: `Bearer ${sessionToken()}` }, { ...BODY, model });

  it("takes an old server's embedding call and records it under the current id", async () => {
    const token = serverToken({
      purpose: "memory_embed",
      thread_id: undefined,
      run_id: undefined,
      model: OLD_EMBED,
      max_output_tokens: 1,
    });
    const r = await post("/v1/embeddings", asServer(token), { model: OLD_EMBED, input: "x" });
    expect(r.status).toBe(200);
    expect((JSON.parse(hits[0]?.body ?? "{}") as { model?: string }).model).toBe(OLD_EMBED);
    expect(admitted[0]).toMatchObject({ model: NEW_EMBED });
    await expect.poll(() => records.length).toBe(1);
    expect(records[0]).toMatchObject({ model: NEW_EMBED, purpose: "memory_embed" });
  });

  it("lets a sandbox call an enabled model by its old id, checked and recorded as the current one", async () => {
    principal = { ...principal, enabledModels: [MODEL, NEW_CHAT] };
    const r = await sandboxCall(OLD_CHAT);
    expect(r.status).toBe(200);
    expect(admitted[0]).toMatchObject({ model: NEW_CHAT });
    await expect.poll(() => records.length).toBe(1);
    expect(records[0]).toMatchObject({ model: NEW_CHAT });
  });

  it("refuses the old id of a model the team did not enable, as it refuses the new one", async () => {
    for (const model of [OLD_CHAT, NEW_CHAT]) {
      const r = await sandboxCall(model);
      expect([r.status, r.code]).toEqual([403, "model_not_enabled"]);
    }
    expect(hits).toEqual([]);
  });
});
