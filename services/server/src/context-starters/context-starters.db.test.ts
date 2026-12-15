import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { loadEnvelope, recordModelUsage, type UsageKind } from "@kaiju/db";
import {
  CONTEXT_STARTERS_RATE,
  SERVER_CALL_TOKEN_HEADER,
  type ServerCallClaims,
} from "@kaiju/protocol";
import { generateSessionKeyPair, verifyServerCallToken } from "@kaiju/session-token";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AppCallRequest } from "../apps/app-caller.js";
import { appCallDepsFor } from "../apps/call-deps.js";
import type { ProbeResult } from "../connectors/probe.js";
import { hitRateLimit } from "../rate-limit.js";
import { purgeExpiredContextStarters } from "../retention/context-starters.js";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";
import { MemoryObjects } from "../testing/memory-objects.js";

/**
 * KOBE-1001 (spec smart-starters section 7, CS-A): context-aware starters end to end against
 * Postgres with the real server-call client and a gateway stand-in that verifies the token (a
 * run-less `context_starters` claim on the member) and writes the ledger row the gateway writes;
 * a fake mcp-proxy for the picker's describe and sample calls. Settings, hide, cache (never
 * across members), rate limit, CSD-2 fallbacks, audit and retention.
 */
const must = <T>(v: T | undefined): T => {
  if (v === undefined) throw new Error("expected a value");
  return v;
};
const team = randomUUID();
const PAIR = generateSessionKeyPair();
const objects = new MemoryObjects();
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

let h: Harness;
let admin: TestBrowser;
let alice: TestBrowser;
let bob: TestBrowser;
let adminId = "";
let aliceId = "";
let bobId = "";

interface GatewayCall {
  readonly claims: ServerCallClaims;
  readonly body: { model: string; messages: { role: string; content: string }[] };
}
const gateway = {
  calls: [] as GatewayCall[],
  status: 200,
  /** When set, every call waits for it first (a slow model). */
  hold: undefined as Promise<void> | undefined,
  reply: JSON.stringify({
    chips: [
      { label: "Chart revenue by region", prompt: "Chart revenue by region from the file." },
      { label: "Find the biggest month", prompt: "Which month had the highest revenue?" },
    ],
  }),
};

const gatewayFetch: typeof fetch = async (_url, init) => {
  const headers = init?.headers as Record<string, string>;
  const verified = verifyServerCallToken(
    PAIR.verify,
    headers[SERVER_CALL_TOKEN_HEADER] ?? "",
    Math.floor(Date.now() / 1000),
  );
  if (!verified.ok) return new Response("{}", { status: 401 });
  const { claims } = verified;
  gateway.calls.push({ claims, body: JSON.parse(String(init?.body)) as GatewayCall["body"] });
  if (gateway.hold) await gateway.hold;
  if (gateway.status !== 200) {
    return new Response(JSON.stringify({ code: "budget_exceeded" }), { status: gateway.status });
  }
  await recordModelUsage(h.deps.database.db, [
    {
      id: randomUUID(),
      teamId: claims.team_id,
      userId: claims.user_id,
      sandboxId: undefined,
      runId: claims.run_id,
      kind: claims.purpose as UsageKind,
      at: new Date(),
      route: "openai",
      model: claims.model,
      status: 200,
      inputTokens: 400,
      outputTokens: 60,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      usageSource: "reported",
      durationMs: 30,
      ttfbMs: 10,
      aborted: false,
    },
  ]);
  return new Response(
    JSON.stringify({
      choices: [{ message: { role: "assistant", content: gateway.reply }, finish_reason: "stop" }],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
};

// The connector: a picker app (open_picker) and its app-visible read tools; a write tool.
const MIME = "text/html;profile=mcp-app";
const schema = {
  type: "object",
  properties: { table: { type: "string" } },
  additionalProperties: false,
};
const tool = (name: string, extra: Record<string, unknown>) => ({
  name,
  description: `${name} tool`,
  inputSchema: schema,
  ...extra,
});
const READ_APP = { annotations: { readOnlyHint: true }, _meta: { ui: { visibility: ["app"] } } };
const TOOLS = [
  tool("open_picker", {
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: "ui://lake/picker" } },
  }),
  tool("describe_table", READ_APP),
  tool("sample_rows", READ_APP),
  tool("drop_table", { annotations: { destructiveHint: true } }),
];
const RESOURCES = [
  {
    uri: "ui://lake/picker",
    mimeType: MIME,
    text: "<!doctype html><title>Picker</title>",
    meta: {},
  },
];
const proxied: AppCallRequest[] = [];
const ROWS = Array.from({ length: 25 }, (_, i) => ({ region: `r${i}`, revenue: i * 10 }));

let connectorId = "";

async function upload(
  owner: string,
  name: string,
  content: string,
  mime = "text/csv",
): Promise<string> {
  const id = randomUUID();
  const key = `teams/${team}/users/${owner}/uploads/${id}`;
  const body = Buffer.from(content);
  await objects.put(key, Readable.from([body]), body.length);
  await h.admin.query(
    `INSERT INTO files (team_id, id, user_id, kind, name, size_bytes, sha256, mime_type, blob_ref)
     VALUES ($1, $2, $3, 'upload', $4, $5, $6, $7, $8)`,
    [team, id, owner, name, body.length, sha(body), mime, key],
  );
  return id;
}

const ask = (who: TestBrowser, artifacts: unknown[], stage: "template" | "model") =>
  who.post("/v1/context-starters", { agentId: null, artifacts, stage });

const audits = async (action: string) =>
  (
    await h.admin.query<{ actor_id: string | null; target: Record<string, unknown> }>(
      `SELECT actor_id, target FROM audit_log WHERE action = $1 AND team_id = $2 ORDER BY seq`,
      [action, team],
    )
  ).rows;

beforeAll(async () => {
  h = await openHarness({
    blobs: { objects, prefix: "" },
    serverCalls: { gatewayUrl: "http://gateway.invalid", key: PAIR.signing, fetch: gatewayFetch },
    envelope: must(loadEnvelope({ KAIJU_ENVELOPE_KEY: "e".repeat(48) })),
    connectors: { resolve: async () => ["93.184.216.34"] },
    connectorProbe: {
      probe: async (): Promise<ProbeResult> => ({
        ok: true,
        tools: TOOLS,
        uiResources: RESOURCES,
      }),
    },
    appCaller: {
      call: async (request) => {
        proxied.push(request);
        if (request.tool === "describe_table") {
          return {
            ok: true,
            result: {
              structuredContent: {
                columns: [
                  { name: "region", type: "text" },
                  { name: "revenue", type: "numeric" },
                ],
              },
            },
          };
        }
        return { ok: true, result: { structuredContent: { rows: ROWS } } };
      },
    },
  });
  adminId = await h.createUser("admin@cs.test", "admin");
  aliceId = await h.createUser("alice@cs.test");
  bobId = await h.createUser("bob@cs.test");
  await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, 'cs', 'CS')`, [team]);
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role)
     VALUES ($1, $2, 'team_admin'), ($1, $3, 'member'), ($1, $4, 'member')`,
    [team, adminId, aliceId, bobId],
  );
  await h.admin.query(
    `INSERT INTO model_providers (id, kind, name, api_key_enc, created_by)
     VALUES ('openai', 'openai', 'openai', 'v2.test.sealed-provider-key', $1) ON CONFLICT (id) DO NOTHING`,
    [adminId],
  );
  await h.admin.query(
    `INSERT INTO model_catalog (alias, provider_id, model, created_by)
     VALUES ('small', 'openai', 'small-fake', $1) ON CONFLICT (alias) DO NOTHING`,
    [adminId],
  );
  await h.admin.query(
    `INSERT INTO team_models (team_id, alias, is_default, enabled_by) VALUES ($1, 'small', true, $2)`,
    [team, adminId],
  );
  admin = await h.signIn("admin@cs.test");
  alice = await h.signIn("alice@cs.test");
  bob = await h.signIn("bob@cs.test");
  for (const who of [admin, alice, bob]) {
    expect((await who.put("/v1/me/teams/active", { teamId: team })).status).toBe(200);
    who.team = team;
  }
  const made = await admin.post("/v1/site/connectors", {
    name: "lake",
    url: "https://lake.example/mcp",
  });
  connectorId = made.json.connector.id as string;
  if (made.json.pin?.ok !== true) {
    expect((await admin.post(`/v1/site/connectors/${connectorId}/pin`)).json.pin).toMatchObject({
      ok: true,
    });
  }
  await h.admin.query(
    `INSERT INTO team_connectors (team_id, connector_id, exposure, enabled_tools, enabled_by)
     VALUES ($1, $2, 'all', '{}', $3)`,
    [team, connectorId, adminId],
  );
});

afterAll(async () => {
  await h?.close();
});

beforeEach(async () => {
  gateway.calls = [];
  gateway.status = 200;
  proxied.length = 0;
  const { limiter } = appCallDepsFor(h.deps);
  for (const id of [adminId, aliceId, bobId]) await limiter.reset(id);
});

describe("settings (CS-4)", () => {
  it("is on by default, allowed by the Site, changed by Workspace admins only, audited", async () => {
    const got = await alice.get("/v1/team/context-starters");
    expect(got.json).toEqual({ enabled: true, site_allowed: true, active: true });
    expect((await alice.put("/v1/team/context-starters", { enabled: false })).status).toBe(403);
    expect((await alice.get("/v1/team/context-starters/hide")).json).toEqual({
      hidden: false,
      active: true,
    });
    // Turning off deletes the Workspace's cached answers at once.
    await h.admin.query(
      `INSERT INTO context_starter_cache (team_id, user_id, cache_key, chips, expires_at)
       VALUES ($1, $2, $3, '[{"label":"a","prompt":"b"}]', now() + interval '1 hour')`,
      [team, aliceId, "f".repeat(64)],
    );
    const off = await admin.put("/v1/team/context-starters", { enabled: false });
    expect(off.json).toEqual({ enabled: false, site_allowed: true, active: false });
    const upId = await upload(aliceId, "a.csv", "x,y\n1,2\n");
    const refused = await ask(alice, [{ kind: "upload", fileId: upId }], "template");
    expect(refused.status).toBe(403);
    expect(refused.json.code).toBe("disabled");
    expect(
      (await h.admin.query(`SELECT 1 FROM context_starter_cache WHERE team_id = $1`, [team]))
        .rowCount,
    ).toBe(0);
    expect((await admin.put("/v1/team/context-starters", { enabled: true })).json.active).toBe(
      true,
    );
    const changed = await audits("team.context_starters_changed");
    expect(changed.map((r) => r.target)).toEqual([
      { enabled: false, deletedCached: 1 },
      { enabled: true },
    ]);
  });

  it("answers 403 while the Site forbids the feature", async () => {
    const root = admin;
    expect(
      (await root.put("/v1/site/settings", { contextStartersAllowed: false })).json
        .contextStartersAllowed,
    ).toBe(false);
    const upId = await upload(aliceId, "a.csv", "x\n");
    expect((await ask(alice, [{ kind: "upload", fileId: upId }], "template")).status).toBe(403);
    expect((await alice.get("/v1/team/context-starters")).json.active).toBe(false);
    await root.put("/v1/site/settings", { contextStartersAllowed: true });
    const site = await h.admin.query(
      `SELECT target FROM audit_log WHERE action = 'site.settings.updated'
          AND target->>'setting' = 'context_starters_allowed' ORDER BY seq`,
    );
    expect(site.rows.map((r) => r.target.value)).toEqual([false, true]);
  });

  it("lets a member hide the chips for themselves only, audited", async () => {
    const hidden = await bob.put("/v1/team/context-starters/hide", { hidden: true });
    expect(hidden.json).toEqual({ hidden: true, active: true });
    const upId = await upload(bobId, "b.csv", "x\n");
    expect((await ask(bob, [{ kind: "upload", fileId: upId }], "template")).status).toBe(403);
    const aliceUp = await upload(aliceId, "a.csv", "x\n");
    expect((await ask(alice, [{ kind: "upload", fileId: aliceUp }], "template")).status).toBe(200);
    await bob.put("/v1/team/context-starters/hide", { hidden: false });
    const rows = await audits("team.context_starters_hide_changed");
    expect(rows.map((r) => [r.actor_id, r.target.hidden])).toEqual([
      [bobId, true],
      [bobId, false],
    ]);
  });
});

describe("template stage (CS-1)", () => {
  it("answers from names and types at once, with no model call and no sample", async () => {
    const a = await upload(aliceId, "q3.csv", "region,revenue\nnorth,1\n");
    const b = await upload(aliceId, "q4.csv", "region,revenue\nsouth,2\n");
    const res = await ask(
      alice,
      [
        { kind: "upload", fileId: a },
        { kind: "upload", fileId: b },
      ],
      "template",
    );
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json.source).toBe("template");
    expect((res.json.chips as { label: string }[])[0]?.label).toBe("Compare q3.csv and q4.csv");
    expect(gateway.calls).toEqual([]);
    expect(proxied).toEqual([]);
  });

  it("answers 404 for another member's upload, an unknown file or an unusable connector", async () => {
    const bobs = await upload(bobId, "secret.csv", "x\n");
    const cases = [
      [{ kind: "upload", fileId: bobs }],
      [{ kind: "upload", fileId: randomUUID() }],
      [{ kind: "workspace_file", path: "nope/missing.csv" }],
      [{ kind: "workspace_file", path: "../etc/passwd" }],
      [{ kind: "object", connectorId: randomUUID(), objectKind: "table", ref: "t" }],
    ];
    for (const artifacts of cases) {
      const res = await ask(alice, artifacts, "template");
      expect(res.status, JSON.stringify(artifacts)).toBe(404);
      expect(res.json.code).toBe("unknown_artifact");
    }
  });

  it("refuses a malformed body", async () => {
    expect((await alice.post("/v1/context-starters", { stage: "template" })).status).toBe(400);
  });
});

describe("model stage (CS-2, CS-3, CS-8)", () => {
  it("samples the upload, calls the model on the member's budget and caches per member", async () => {
    const content = "region,revenue\nnorth,120\nsouth,80\n";
    const id = await upload(aliceId, "sales.csv", content);
    const res = await ask(alice, [{ kind: "upload", fileId: id }], "model");
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json).toMatchObject({ source: "model" });
    expect((res.json.chips as { label: string }[]).map((c) => c.label)).toEqual([
      "Chart revenue by region",
      "Find the biggest month",
    ]);
    expect(gateway.calls).toHaveLength(1);
    const call = gateway.calls[0];
    expect(call?.claims).toMatchObject({ purpose: "context_starters", user_id: aliceId });
    expect(call?.claims.run_id).toBeUndefined();
    expect(call?.body.messages[1]?.content).toContain("> north,120");
    const usage = await h.admin.query(
      `SELECT user_id, run_id FROM run_usage WHERE team_id = $1 AND kind = 'context_starters'`,
      [team],
    );
    expect(usage.rows).toEqual([{ user_id: aliceId, run_id: null }]);
    // The same set again: the cache, free (no call, no rate token).
    const again = await ask(alice, [{ kind: "upload", fileId: id }], "model");
    expect(again.json.source).toBe("cache");
    expect(gateway.calls).toHaveLength(1);
    // Bob's upload of the same bytes never reads Alice's answer.
    const bobs = await upload(bobId, "sales.csv", content);
    const bobRes = await ask(bob, [{ kind: "upload", fileId: bobs }], "model");
    expect(bobRes.json.source).toBe("model");
    expect(gateway.calls).toHaveLength(2);
    const rows = await h.admin.query(
      `SELECT user_id FROM context_starter_cache WHERE team_id = $1 ORDER BY user_id`,
      [team],
    );
    expect(rows.rows.map((r) => r.user_id).sort()).toEqual([aliceId, bobId].sort());
  });

  it("keeps the template chips silently on a budget refusal or an unusable reply (CSD-2)", async () => {
    const id = await upload(aliceId, "plan.md", "# Plan\n- ship it\n", "text/markdown");
    gateway.status = 402;
    const refused = await ask(alice, [{ kind: "upload", fileId: id }], "model");
    expect(refused.status).toBe(200);
    expect(refused.json.source).toBe("template");
    expect((refused.json.chips as { label: string }[])[0]?.label).toBe(
      "Summarise plan.md in five bullets",
    );
    gateway.status = 200;
    const saved = gateway.reply;
    gateway.reply = "Sorry, I cannot help.";
    const unusable = await ask(alice, [{ kind: "upload", fileId: id }], "model");
    gateway.reply = saved;
    expect(unusable.json.source).toBe("template");
  });

  it("refuses with 429 past 20 cache-missing calls a minute (CSD-1)", async () => {
    for (let i = 0; i < CONTEXT_STARTERS_RATE.max; i += 1) {
      await hitRateLimit(
        h.deps.database.db,
        `context-starters:${team}:${bobId}`,
        CONTEXT_STARTERS_RATE,
      );
    }
    const id = await upload(bobId, "fresh.csv", `x\n${randomUUID()}\n`);
    const limited = await ask(bob, [{ kind: "upload", fileId: id }], "model");
    expect(limited.status).toBe(429);
    expect(limited.json.code).toBe("rate_limited");
    // The template stage takes no token.
    expect((await ask(bob, [{ kind: "upload", fileId: id }], "template")).status).toBe(200);
  });

  it("describes and samples a picked table through the connector's read-only tools (ac-2)", async () => {
    const object = {
      kind: "object",
      connectorId,
      objectKind: "table",
      ref: "sales.orders",
      name: "orders",
      describe: { tool: "describe_table", arguments: { table: "sales.orders" } },
      sample: { tool: "sample_rows", arguments: { table: "sales.orders" } },
    };
    const template = await ask(alice, [object], "template");
    expect((template.json.chips as { label: string }[])[0]?.label).toBe(
      "Describe the columns of orders",
    );
    expect(proxied).toEqual([]);
    const res = await ask(alice, [object], "model");
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json.source).toBe("model");
    expect(proxied.map((p) => p.tool)).toEqual(["describe_table", "sample_rows"]);
    const user = gateway.calls.at(-1)?.body.messages[1]?.content ?? "";
    expect(user).toContain("columns: region text, revenue numeric");
    expect(user).toContain("| r19 | 190");
    expect(user).not.toContain("| r20 |");
    const sampled = await audits("mcp.context_starters_sample");
    expect(sampled.map((r) => [r.target.call, r.target.decision])).toEqual([
      ["describe", "allowed"],
      ["sample", "allowed"],
    ]);
    expect(JSON.stringify(sampled)).not.toContain("sales.orders");
  });

  it("never runs a write tool the browser names as a sample, and still answers", async () => {
    const before = proxied.length;
    const res = await ask(
      alice,
      [
        {
          kind: "object",
          connectorId,
          objectKind: "table",
          ref: "sales.returns",
          sample: { tool: "drop_table", arguments: { table: "sales.returns" } },
        },
      ],
      "model",
    );
    expect(res.status).toBe(200);
    expect(proxied.slice(before).map((p) => p.tool)).not.toContain("drop_table");
    const denied = (await audits("mcp.context_starters_sample")).filter(
      (r) => r.target.decision === "denied",
    );
    expect(denied.at(-1)?.target).toMatchObject({ tool: "drop_table", reason: "app_read_only" });
  });
});

describe("review fixes (KOBE-1001 review)", () => {
  const table = (ref: string) => ({
    kind: "object",
    connectorId,
    objectKind: "table",
    ref,
    describe: { tool: "describe_table", arguments: { table: ref } },
    sample: { tool: "sample_rows", arguments: { table: ref } },
  });

  it("makes no connector call on a cache hit", async () => {
    const first = await ask(alice, [table("cache.hit")], "model");
    expect(first.json.source).toBe("model");
    const before = proxied.length;
    const again = await ask(alice, [table("cache.hit")], "model");
    expect(again.json.source).toBe("cache");
    expect(proxied.length).toBe(before);
  });

  it("calls the connector for five objects at most, and only within the member's limit", async () => {
    // The 429 case above spent Bob's window: start from a full one.
    await h.admin.query(`DELETE FROM kobe_rate_limits WHERE key LIKE $1`, [
      `kobe:context-starters:%`,
    ]);
    const seven = Array.from({ length: 7 }, (_, i) => table(`cap.t${i}`));
    const res = await ask(bob, seven, "model");
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const refs = new Set(proxied.map((p) => p.arguments.table));
    expect(proxied).toHaveLength(10);
    expect([...refs].sort()).toEqual(["cap.t0", "cap.t1", "cap.t2", "cap.t3", "cap.t4"]);
    // Two tokens left: one for the request, one for a single connector call.
    await h.admin.query(`DELETE FROM kobe_rate_limits WHERE key LIKE $1`, [
      `kobe:context-starters:%`,
    ]);
    for (let i = 0; i < CONTEXT_STARTERS_RATE.max - 2; i += 1) {
      await hitRateLimit(
        h.deps.database.db,
        `context-starters:${team}:${bobId}`,
        CONTEXT_STARTERS_RATE,
      );
    }
    proxied.length = 0;
    const limited = await ask(bob, [table("cap.x1"), table("cap.x2")], "model");
    expect(limited.status).toBe(200);
    expect(proxied).toHaveLength(1);
    await h.admin.query(`DELETE FROM kobe_rate_limits WHERE key LIKE $1`, [
      `kobe:context-starters:%`,
    ]);
  });

  it("gives a waiter behind a failed first call the template chips, not 429 (CSD-2)", async () => {
    const id = await upload(aliceId, "wait.csv", `a,b\n${randomUUID()},1\n`);
    let release: () => void = () => undefined;
    gateway.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    gateway.status = 500;
    const first = ask(alice, [{ kind: "upload", fileId: id }], "model");
    while (gateway.calls.length === 0) await new Promise((r) => setTimeout(r, 10));
    // Block the cache table so the waiter parks on its cache read, which comes after it has
    // found the first call in flight; release the first call only once it is parked there.
    await h.admin.query("BEGIN");
    let second: ReturnType<typeof ask>;
    try {
      await h.admin.query("LOCK TABLE context_starter_cache IN ACCESS EXCLUSIVE MODE");
      second = ask(alice, [{ kind: "upload", fileId: id }], "model");
      for (;;) {
        const { rows } = await h.admin.query(
          `SELECT 1 FROM pg_stat_activity
            WHERE wait_event_type = 'Lock' AND datname = current_database()
              AND pid <> pg_backend_pid()`,
        );
        if (rows.length > 0) break;
        await new Promise((r) => setTimeout(r, 10));
      }
    } finally {
      await h.admin.query("COMMIT");
    }
    release();
    gateway.hold = undefined;
    const [a, b] = await Promise.all([first, second]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.json.source, b.json.source]).toEqual(["template", "template"]);
    expect(gateway.calls).toHaveLength(1);
  });

  it("asks again for a renamed copy, so no chip shows the old name", async () => {
    const content = `x,y\n${randomUUID()},2\n`;
    const a = await upload(aliceId, "old-name.csv", content);
    expect((await ask(alice, [{ kind: "upload", fileId: a }], "model")).json.source).toBe("model");
    const b = await upload(aliceId, "new-name.csv", content);
    expect((await ask(alice, [{ kind: "upload", fileId: b }], "model")).json.source).toBe("model");
    expect(gateway.calls).toHaveLength(2);
  });
});

describe("retention (spec 7.3)", () => {
  it("deletes expired answers and audits the count", async () => {
    await h.admin.query(
      `INSERT INTO context_starter_cache (team_id, user_id, cache_key, chips, created_at, expires_at)
       VALUES ($1, $2, $3, '[{"label":"a","prompt":"b"}]', now() - interval '2 days',
               now() - interval '1 day')`,
      [team, bobId, "e".repeat(64)],
    );
    const out = await purgeExpiredContextStarters(h.deps.database.db, team);
    expect(out.cached).toBe(1);
    const rows = await audits("retention.context_starters_purged");
    expect(rows.at(-1)?.target).toEqual({ cached: 1 });
  });
});
