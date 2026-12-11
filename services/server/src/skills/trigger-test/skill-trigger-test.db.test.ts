import { randomUUID } from "node:crypto";
import { recordModelUsage, type UsageKind } from "@kaiju/db";
import { SERVER_CALL_TOKEN_HEADER, type ServerCallClaims } from "@kaiju/protocol";
import { generateSessionKeyPair, verifyServerCallToken } from "@kaiju/session-token";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RawBody, type TestBrowser } from "../../testing/browser.js";
import { openHarness, type Harness } from "../../testing/harness.js";

/**
 * KOBE-964 (spec skill-builder SB-13): the skill builder's trigger test end to end against
 * Postgres with the real server-call client and a gateway stand-in that verifies the token (a
 * run-less `skill_trigger_test` claim on the member), answers as a model would and writes the
 * ledger row the gateway writes. What runs is what was estimated (`estimate_stale`).
 */
const team = randomUUID();
const PAIR = generateSessionKeyPair();
let h: Harness;
let author: TestBrowser;
let other: TestBrowser;
let authorId = "";
let otherId = "";

interface GatewayCall {
  readonly claims: ServerCallClaims;
  readonly body: { model: string; messages: { role: string; content: string }[] };
}
const isWriting = (call: GatewayCall) =>
  call.body.messages[0]?.content.includes("Write test requests") === true;
const GENERATED = {
  should_trigger: [
    "Make the quarterly sales report",
    "Build me a sales report for Q3",
    "I need the sales numbers as a report",
    "Sales report for last quarter please",
  ],
  near_miss: [
    "What does a sales report usually contain?",
    "Write an email to the sales team",
    "Summarise this marketing plan",
    "Make a chart of my running times",
  ],
};
/** The judge: loads the skill for prompts that mention "sales report", with a reason each. */
function judged(call: GatewayCall): string {
  const user = call.body.messages[1]?.content ?? "";
  const lines = [...user.matchAll(/^(\d+)\. (.*)$/gm)];
  return JSON.stringify({
    results: lines.map(([, n, text]) => ({
      n: Number(n),
      load: /sales report/i.test(text ?? ""),
      reason: `about ${text?.slice(0, 20)}`,
    })),
  });
}
const gateway = {
  calls: [] as GatewayCall[],
  reply: (call: GatewayCall): string =>
    isWriting(call) ? JSON.stringify(GENERATED) : judged(call),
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
  const call = { claims, body: JSON.parse(String(init?.body)) as GatewayCall["body"] };
  gateway.calls.push(call);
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
      choices: [
        { message: { role: "assistant", content: gateway.reply(call) }, finish_reason: "stop" },
      ],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
};

const DESCRIPTION = "Builds the quarterly sales report. Use when asked for a sales report.";
const skillMd = (description: string) =>
  `---\nname: sales-report\ndescription: ${description}\n---\n# Sales report\nAdd a totals row.\n`;

async function newDraft(who: TestBrowser, description = DESCRIPTION) {
  const made = await who.post("/v1/skills/drafts", { name: "sales-report" });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  const id = (made.json.draft as { id: string }).id;
  const rev = (made.json.draft as { rev: number }).rev;
  const put = await who.request(
    "PUT",
    `/v1/skills/drafts/${id}/files/SKILL.md`,
    new RawBody(new TextEncoder().encode(skillMd(description)), "text/plain"),
    { "if-match": `"${rev}"` },
  );
  expect(put.status, JSON.stringify(put.json)).toBe(200);
  return { id, rev: (put.json.draft as { rev: number }).rev };
}

type Prompt = { prompt: string; shouldTrigger: boolean };
const estimateOf = async (who: TestBrowser, id: string, prompts?: Prompt[]) =>
  who.post(`/v1/skills/drafts/${id}/trigger-test/estimate`, prompts ? { prompts } : {});
/** What Run sends back: the estimate the member saw, without its price. */
const seen = (e: Record<string, unknown>) => {
  const { costUsd: _c, ...rest } = e;
  return rest;
};
/** Estimate, then run what was estimated. */
async function estimateAndRun(who: TestBrowser, id: string, prompts?: Prompt[]) {
  const est = await estimateOf(who, id, prompts);
  expect(est.status, JSON.stringify(est.json)).toBe(200);
  return who.post(`/v1/skills/drafts/${id}/trigger-test`, {
    ...(prompts ? { prompts } : {}),
    estimated: seen(est.json),
  });
}

beforeAll(async () => {
  h = await openHarness({
    serverCalls: { gatewayUrl: "http://gateway.invalid", key: PAIR.signing, fetch: gatewayFetch },
  });
  authorId = await h.createUser("author@trigger.test");
  otherId = await h.createUser("other@trigger.test");
  await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, 'trigger', 'Trigger')`, [
    team,
  ]);
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member'), ($1, $3, 'member')`,
    [team, authorId, otherId],
  );
  await h.admin.query(
    `INSERT INTO model_providers (id, kind, name, api_key_enc, created_by)
     VALUES ('openai', 'openai', 'openai', 'v2.test.sealed-provider-key', $1) ON CONFLICT (id) DO NOTHING`,
    [authorId],
  );
  await h.admin.query(
    `INSERT INTO model_catalog (alias, provider_id, model, input_usd_per_mtok, output_usd_per_mtok, created_by)
     VALUES ('k2', 'openai', 'k2-fake', 2, 10, $1) ON CONFLICT (alias) DO NOTHING`,
    [authorId],
  );
  await h.admin.query(
    `INSERT INTO team_models (team_id, alias, is_default, enabled_by) VALUES ($1, 'k2', true, $2)`,
    [team, authorId],
  );
  author = await h.signIn("author@trigger.test");
  other = await h.signIn("other@trigger.test");
  for (const who of [author, other]) {
    expect((await who.put("/v1/me/teams/active", { teamId: team })).status).toBe(200);
    who.team = team;
  }
});

afterAll(async () => {
  await h?.close();
});

beforeEach(() => {
  gateway.calls = [];
  gateway.reply = (call) => (isWriting(call) ? JSON.stringify(GENERATED) : judged(call));
});

describe("trigger test (KOBE-964)", () => {
  it("estimates two calls when Kaiju writes the prompts, one for the member's, from their real lengths", async () => {
    const d = await newDraft(author);
    const generate = await estimateOf(author, d.id);
    expect(generate.status, JSON.stringify(generate.json)).toBe(200);
    expect(generate.json).toMatchObject({ rev: d.rev, calls: 2, prompts: 0, model: "k2" });
    expect(generate.json.promptsHash).toMatch(/^[0-9a-f]{64}$/);
    expect(generate.json.costUsd).toBeGreaterThan(0);
    const short = await estimateOf(author, d.id, [{ prompt: "Hi", shouldTrigger: true }]);
    expect(short.json).toMatchObject({ rev: d.rev, calls: 1, prompts: 1 });
    expect(short.json.costUsd as number).toBeLessThan(generate.json.costUsd as number);
    const long = await estimateOf(author, d.id, [{ prompt: "x".repeat(500), shouldTrigger: true }]);
    expect(long.json.costUsd as number).toBeGreaterThan(short.json.costUsd as number);
    expect(long.json.promptsHash).not.toBe(short.json.promptsHash);
    const many = Array.from({ length: 13 }, (_, i) => ({ prompt: `p${i}`, shouldTrigger: true }));
    expect((await estimateOf(author, d.id, many)).status).toBe(400);
    expect(
      (await estimateOf(author, d.id, [{ prompt: "x".repeat(501), shouldTrigger: true }])).status,
    ).toBe(400);
    expect(gateway.calls).toEqual([]);
  });

  it("writes should-trigger and near-miss prompts, then judges them blind, on the member's budget", async () => {
    const d = await newDraft(author);
    const res = await estimateAndRun(author, d.id);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(gateway.calls).toHaveLength(2);
    for (const call of gateway.calls) {
      expect(call.claims).toMatchObject({ purpose: "skill_trigger_test", user_id: authorId });
      expect(call.claims.run_id).toBeUndefined();
      expect(call.body.messages.map((m) => m.content).join("\n")).toContain(DESCRIPTION);
    }
    // The judge never learns which prompts were meant to trigger.
    const judge = (gateway.calls[1]?.body.messages ?? []).map((m) => m.content).join("\n");
    expect(judge).not.toMatch(/near.miss|should.trigger/i);
    const results = res.json.results as {
      prompt: string;
      shouldTrigger: boolean;
      triggers: boolean;
      reason: string;
    }[];
    expect(res.json).toMatchObject({ rev: d.rev, model: "k2", generated: true });
    expect(results).toHaveLength(8);
    expect(results.filter((r) => r.shouldTrigger)).toHaveLength(4);
    const missed = results.filter((r) => r.shouldTrigger && !r.triggers).map((r) => r.prompt);
    expect(missed).toEqual(["I need the sales numbers as a report"]);
    expect(results.every((r) => r.reason.length > 0)).toBe(true);
    const usage = await h.admin.query(
      `SELECT user_id, run_id FROM run_usage WHERE team_id = $1 AND kind = 'skill_trigger_test'`,
      [team],
    );
    expect(usage.rows.length).toBeGreaterThanOrEqual(2);
    expect(usage.rows.every((r) => r.user_id === authorId && r.run_id === null)).toBe(true);
  });

  it("judges the member's own prompts in one call", async () => {
    const d = await newDraft(author);
    const res = await estimateAndRun(author, d.id, [
      { prompt: "Sales report for March", shouldTrigger: true },
      { prompt: "Tell me a joke", shouldTrigger: false },
    ]);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(gateway.calls).toHaveLength(1);
    expect(res.json).toMatchObject({
      generated: false,
      results: [
        { prompt: "Sales report for March", shouldTrigger: true, triggers: true },
        { prompt: "Tell me a joke", shouldTrigger: false, triggers: false },
      ],
    });
  });

  it("refuses a run whose draft, prompts or model moved on, with the new estimate, and spends nothing", async () => {
    const d = await newDraft(author);
    const before = seen((await estimateOf(author, d.id)).json);
    const moved = await author.request(
      "PUT",
      `/v1/skills/drafts/${d.id}/files/SKILL.md`,
      new RawBody(new TextEncoder().encode(skillMd("Something else. Use for X.")), "text/plain"),
      { "if-match": `"${d.rev}"` },
    );
    expect(moved.status).toBe(200);
    const stale = await author.post(`/v1/skills/drafts/${d.id}/trigger-test`, {
      estimated: before,
    });
    expect(stale.status).toBe(409);
    expect(stale.json).toMatchObject({
      code: "estimate_stale",
      estimate: { rev: d.rev + 1, calls: 2, prompts: 0 },
    });
    // The prompt texts are part of the estimate: same count, other text.
    const one = [{ prompt: "Sales report", shouldTrigger: true }];
    const forOne = seen((await estimateOf(author, d.id, one)).json);
    const text = await author.post(`/v1/skills/drafts/${d.id}/trigger-test`, {
      prompts: [{ prompt: "x".repeat(400), shouldTrigger: true }],
      estimated: forOne,
    });
    expect(text.status).toBe(409);
    expect(text.json).toMatchObject({ code: "estimate_stale", estimate: { calls: 1, prompts: 1 } });
    // So is the model it priced: the team default changed since.
    await h.admin.query(
      `INSERT INTO model_catalog (alias, provider_id, model, input_usd_per_mtok, output_usd_per_mtok, created_by)
       VALUES ('k3', 'openai', 'k3-fake', 20, 100, $1) ON CONFLICT (alias) DO NOTHING`,
      [authorId],
    );
    await h.admin.query(`UPDATE team_models SET is_default = false WHERE team_id = $1`, [team]);
    await h.admin.query(
      `INSERT INTO team_models (team_id, alias, is_default, enabled_by) VALUES ($1, 'k3', true, $2)`,
      [team, authorId],
    );
    try {
      const model = await author.post(`/v1/skills/drafts/${d.id}/trigger-test`, {
        prompts: one,
        estimated: forOne,
      });
      expect(model.status).toBe(409);
      expect(model.json).toMatchObject({ code: "estimate_stale", estimate: { model: "k3" } });
    } finally {
      await h.admin.query(`DELETE FROM team_models WHERE team_id = $1 AND alias = 'k3'`, [team]);
      await h.admin.query(`UPDATE team_models SET is_default = true WHERE team_id = $1`, [team]);
    }
    expect(gateway.calls).toEqual([]);
  });

  it("is 404 for another member's draft and 422 without a description", async () => {
    const d = await newDraft(author);
    const est = await estimateOf(author, d.id);
    expect((await estimateOf(other, d.id)).status).toBe(404);
    const res = await other.post(`/v1/skills/drafts/${d.id}/trigger-test`, {
      estimated: seen(est.json),
    });
    expect(res.status).toBe(404);
    const made = await author.post("/v1/skills/drafts", { name: "no-desc" });
    const id = (made.json.draft as { id: string }).id;
    const rev = (made.json.draft as { rev: number }).rev;
    await author.request(
      "PUT",
      `/v1/skills/drafts/${id}/files/SKILL.md`,
      new RawBody(new TextEncoder().encode("# no frontmatter\n"), "text/plain"),
      { "if-match": `"${rev}"` },
    );
    expect((await estimateOf(author, id)).status).toBe(422);
    expect(gateway.calls).toEqual([]);
  });

  it("answers 502 when the model's reply holds no usable answer", async () => {
    const d = await newDraft(author);
    gateway.reply = () => "I'd rather not.";
    const res = await estimateAndRun(author, d.id, [
      { prompt: "Sales report", shouldTrigger: true },
    ]);
    expect(res.status).toBe(502);
    expect(res.json).toMatchObject({ code: "unreadable_reply" });
  });
});
