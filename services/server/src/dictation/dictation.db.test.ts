import { randomUUID } from "node:crypto";
import { recordModelUsage } from "@kaiju/db";
import {
  SERVER_CALL_TOKEN_HEADER,
  SERVER_CALL_TRANSCRIPTION_PATH,
  serverCallClaimsSchema,
} from "@kaiju/protocol";
import { generateSessionKeyPair } from "@kaiju/session-token";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runWithAuditContext } from "../audit/context.js";
import { createTeamWithAdmin } from "../teams/members.js";
import { RawBody, type TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-1070: composer dictation through the Site's transcription model. The Site setting (off by
 * default), the catalog's transcription models (never a Workspace's), the member route's checks
 * (authz, type, size, rate) and its call through the gateway (a dictation server-call token, the
 * audio once in the body), errors mapped to clear messages, nothing stored, usage priced per
 * minute.
 */
const PAIR = generateSessionKeyPair();
const TRANSCRIPT = "please summarise the open tickets";

interface GatewayHit {
  readonly url: string;
  readonly token: string | undefined;
  readonly body: Record<string, unknown>;
}
const hits: GatewayHit[] = [];
let answer: () => Response = () => Response.json({ text: TRANSCRIPT });

const gatewayFetch: typeof fetch = async (input, init) => {
  const headers = new Headers(init?.headers);
  hits.push({
    url: String(input),
    token: headers.get(SERVER_CALL_TOKEN_HEADER) ?? undefined,
    body: JSON.parse(String(init?.body)) as Record<string, unknown>,
  });
  return answer();
};

let h: Harness;
let as: { owner: TestBrowser; alice: TestBrowser; bob: TestBrowser; anon: TestBrowser };
let team = "";
const ids = { owner: "", alice: "", bob: "" };

const recording = Buffer.from("OggS-fake-opus-frames-".repeat(50));

function multipart(audio: Buffer, type = "audio/webm;codecs=opus", duration = "2500") {
  const boundary = "----kaijudictation";
  const bytes = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="duration_ms"\r\n\r\n${duration}\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="language"\r\n\r\nen-GB\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="dictation.webm"\r\n` +
        `Content-Type: ${type}\r\n\r\n`,
    ),
    audio,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return {
    raw: new RawBody(bytes, `multipart/form-data; boundary=${boundary}`),
    headers: { "content-length": String(bytes.length) },
  };
}

const dictate = (b: TestBrowser, audio = recording, type?: string, extra = {}) => {
  const m = multipart(audio, type);
  return b.request("POST", "/v1/dictation", m.raw, { ...m.headers, ...extra });
};

async function audit(setting: string) {
  const { rows } = await h.admin.query<{ target: Record<string, unknown> }>(
    `SELECT target FROM audit_log WHERE action = 'site.settings.updated' AND target->>'setting' = $1 ORDER BY seq`,
    [setting],
  );
  return rows.map((r) => r.target);
}

beforeAll(async () => {
  h = await openHarness({
    serverCalls: { gatewayUrl: "http://gateway.invalid", key: PAIR.signing, fetch: gatewayFetch },
  });
  ids.owner = await h.createUser("owner@dictation.test", "owner");
  ids.alice = await h.createUser("alice@dictation.test");
  ids.bob = await h.createUser("bob@dictation.test");
  const created = await runWithAuditContext(
    { actor: { kind: "user", id: ids.alice }, ip: null, userAgent: null },
    () => createTeamWithAdmin(h.deps.database.db, { slug: "dict", name: "Dict" }, ids.alice),
  );
  team = created.id;
  as = {
    owner: await h.signIn("owner@dictation.test"),
    alice: await h.signIn("alice@dictation.test"),
    bob: await h.signIn("bob@dictation.test"),
    anon: h.browser(),
  };
  expect((await as.alice.put("/v1/me/teams/active", { teamId: team })).status).toBe(200);
  as.alice.team = team;
  as.bob.team = team;
  await h.admin.query(
    `INSERT INTO model_providers (id, kind, name, api_key_enc, created_by)
       VALUES ('openai', 'openai', 'OpenAI', 'sealed', $1)`,
    [ids.owner],
  );
  await h.admin.query(
    `INSERT INTO model_catalog (alias, provider_id, model, created_by) VALUES ('gpt', 'openai', 'gpt-x', $1)`,
    [ids.owner],
  );
}, 120_000);

afterAll(() => h?.close());

beforeEach(() => {
  hits.length = 0;
  answer = () => Response.json({ text: TRANSCRIPT });
});

describe("dictation (KOBE-1070)", () => {
  it("adds a transcription model with a per-minute price; it is never a Workspace's", async () => {
    const added = await as.owner.post("/v1/site/models/catalog", {
      alias: "whisper",
      provider_id: "openai",
      model: "whisper-1",
      label: "Whisper",
      capability: "transcription",
      usd_per_audio_minute: 0.006,
    });
    expect(added.status).toBe(201);
    expect(added.json.model).toMatchObject({
      capability: "transcription",
      usd_per_audio_minute: 0.006,
    });
    const site = await as.owner.get("/v1/site/models");
    expect(
      (site.json.catalog as { alias: string; capability: string }[]).map((c) => [
        c.alias,
        c.capability,
      ]),
    ).toEqual([
      ["gpt", "chat"],
      ["whisper", "transcription"],
    ]);
    // The capability is fixed: the update schema has no such field.
    const changed = await as.owner.patch("/v1/site/models/catalog/whisper", {
      capability: "chat",
    });
    expect(changed.status).toBe(400);
    // Not in the Workspace's list, and the Workspace admin cannot enable it.
    const listed = await as.alice.get("/v1/team/models");
    expect((listed.json.models as { alias: string }[]).map((m) => m.alias)).toEqual(["gpt"]);
    expect((await as.alice.put("/v1/team/models/whisper", { enabled: true })).status).toBe(404);
    // The database refuses it too, whatever the code path.
    await expect(
      h.admin.query(
        `INSERT INTO team_models (team_id, alias, enabled_by) VALUES ($1, 'whisper', $2)`,
        [team, ids.alice],
      ),
    ).rejects.toThrow(/only chat models/);
    await expect(
      h.admin.query(`UPDATE model_catalog SET capability = 'chat' WHERE alias = 'whisper'`),
    ).rejects.toThrow(/capability cannot change/);
  });

  it("dictates in the browser by default; the Site route refuses then", async () => {
    expect((await as.alice.get("/v1/dictation")).json).toEqual({
      provider: "browser",
      model_label: null,
      max_duration_ms: 120_000,
      max_bytes: 4 * 1024 * 1024,
    });
    const res = await dictate(as.alice);
    expect([res.status, res.json.code]).toEqual([409, "dictation_in_browser"]);
    expect(hits).toEqual([]);
  });

  it("is a Site admin setting: needs a transcription model, audited on a change", async () => {
    expect((await as.owner.get("/v1/site/settings")).json).toMatchObject({
      dictationProvider: "browser",
      dictationModelAlias: null,
    });
    expect(
      (await as.alice.put("/v1/site/settings", { dictationProvider: "site_model" })).status,
    ).toBe(403);
    const noModel = await as.owner.put("/v1/site/settings", { dictationProvider: "site_model" });
    expect([noModel.status, noModel.json.code]).toEqual([400, "model_required"]);
    const chat = await as.owner.put("/v1/site/settings", { dictationModelAlias: "gpt" });
    expect([chat.status, chat.json.code]).toEqual([400, "not_a_transcription_model"]);
    const on = await as.owner.put("/v1/site/settings", {
      dictationProvider: "site_model",
      dictationModelAlias: "whisper",
    });
    expect(on.json).toMatchObject({
      dictationProvider: "site_model",
      dictationModelAlias: "whisper",
    });
    expect(await audit("dictation_provider")).toEqual([
      { setting: "dictation_provider", value: "site_model" },
    ]);
    expect(await audit("dictation_model_alias")).toEqual([
      { setting: "dictation_model_alias", value: "whisper" },
    ]);
    expect((await as.alice.get("/v1/dictation")).json).toMatchObject({
      provider: "site_model",
      model_label: "Whisper",
    });
  });

  it("sends the recording once through the gateway with a dictation token; stores nothing", async () => {
    const res = await dictate(as.alice);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ text: TRANSCRIPT });
    expect(hits).toHaveLength(1);
    const hit = hits[0];
    expect(hit?.url).toBe(`http://gateway.invalid${SERVER_CALL_TRANSCRIPTION_PATH}`);
    expect(hit?.body).toEqual({
      model: "openai/whisper-1",
      audio_base64: recording.toString("base64"),
      mime_type: "audio/webm",
      duration_ms: 2500,
      language: "en-GB",
    });
    const payload = JSON.parse(
      Buffer.from(String(hit?.token).split(".")[1] ?? "", "base64url").toString(),
    ) as unknown;
    const claims = serverCallClaimsSchema.parse(payload);
    expect(claims).toMatchObject({
      purpose: "dictation",
      team_id: team,
      user_id: ids.alice,
      model: "openai/whisper-1",
    });
    expect(claims.run_id).toBeUndefined();
    // Neither the audio nor the transcript was written anywhere.
    const { rows } = await h.admin.query<{ n: string }>(
      `SELECT count(*) AS n FROM audit_log WHERE target::text LIKE $1 OR target::text LIKE $2`,
      [`%${TRANSCRIPT}%`, `%${recording.toString("base64").slice(0, 40)}%`],
    );
    expect(rows[0]?.n).toBe("0");
  });

  it("is for members of the Workspace who can chat", async () => {
    expect((await dictate(as.anon)).status).toBe(401);
    // Not a member: no active Workspace to act in (409 no_active_team), never a transcription.
    const outsider = await dictate(as.bob);
    expect([outsider.status, outsider.json.code]).toEqual([409, "no_active_team"]);
    expect((await as.bob.put("/v1/me/teams/active", { teamId: team })).status).not.toBe(200);
    expect((await as.bob.get("/v1/dictation")).status).toBe(409);
    expect(hits).toEqual([]);
  });

  it("refuses other audio types, oversized recordings and a missing length", async () => {
    const wav = await dictate(as.alice, recording, "audio/wav");
    expect([wav.status, wav.json.code]).toEqual([415, "unsupported_audio"]);
    const big = await dictate(as.alice, Buffer.alloc(4 * 1024 * 1024 + 1, 7));
    expect([big.status, big.json.code]).toEqual([413, "recording_too_large"]);
    const m = multipart(recording);
    const lied = await as.alice.request("POST", "/v1/dictation", m.raw, {
      "content-length": String(200 * 1024 * 1024),
    });
    expect(lied.status).toBe(413);
    const json = await as.alice.post("/v1/dictation", { audio: "x" });
    expect(json.status).toBe(415);
    expect(hits).toEqual([]);
  });

  it("maps the gateway's refusals to clear messages", async () => {
    const cases: [Response, number, string][] = [
      [
        Response.json({ error: { code: "budget_exhausted" } }, { status: 402 }),
        402,
        "budget_exhausted",
      ],
      [Response.json({ error: { code: "rate_limited" } }, { status: 429 }), 429, "rate_limited"],
      [
        Response.json({ error: { code: "model_gateway_unavailable" } }, { status: 502 }),
        502,
        "transcription_failed",
      ],
      [
        Response.json({ error: { code: "member_inactive" } }, { status: 403 }),
        503,
        "dictation_unavailable",
      ],
      [Response.json({ nope: true }), 502, "transcription_failed"],
    ];
    for (const [reply, status, code] of cases) {
      answer = () => reply;
      const res = await dictate(as.alice);
      expect([res.status, res.json.code], code).toEqual([status, code]);
      expect(res.json.message).toMatch(/\.$/);
    }
  });

  it("limits each member to 20 recordings a minute", async () => {
    let last = 0;
    for (let i = 0; i < 21; i += 1) last = (await dictate(as.alice)).status;
    expect(last).toBe(429);
  });

  it("prices a dictation usage row per minute of audio, on top of token prices", async () => {
    await h.admin.query(
      `UPDATE model_catalog SET usd_per_audio_minute = 0.5 WHERE alias = 'whisper'`,
    );
    const id = randomUUID();
    await recordModelUsage(h.deps.database.db, [
      {
        id,
        teamId: team,
        userId: ids.alice,
        sandboxId: undefined,
        runId: undefined,
        kind: "dictation",
        at: new Date(),
        route: "openai",
        model: "openai/whisper-1",
        status: 200,
        inputTokens: 0,
        outputTokens: 12,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        usageSource: "reported",
        durationMs: 800,
        ttfbMs: 700,
        aborted: false,
        audioMs: 90_000,
      },
    ]);
    const { rows } = await h.admin.query<{ cost: string; audio: number; kind: string }>(
      `SELECT cost_usd AS cost, audio_ms AS audio, kind FROM run_usage WHERE id = $1`,
      [id],
    );
    expect(rows[0]).toMatchObject({ kind: "dictation", audio: 90_000 });
    expect(Number(rows[0]?.cost)).toBeCloseTo(0.75, 8);
  });
});
