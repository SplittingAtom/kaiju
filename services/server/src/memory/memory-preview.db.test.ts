import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { sql, withTeam } from "@kaiju/db";
import { buildRunSemantic } from "./items/run-memory.js";
import { startVectorLeg } from "./items/vector-leg.js";
import { EventStreamFixture, must, type Person } from "../testing/event-stream-fixture.js";
import { publishVersion } from "../testing/publish-version.js";
import { MemoryObjects } from "../testing/memory-objects.js";
import { conceptVector } from "../testing/fake-embeddings.js";
import {
  PreviewError,
  admitMemoryPreview,
  previewRunMemory,
  type PreviewDeps,
  type PreviewViewer,
} from "./preview/preview.js";
import { previewSiteLayers } from "./preview/site-layers.js";
import type { PreviewInput, PreviewResult } from "./preview/types.js";
import type { PreviewEmbedder } from "./preview/vectors.js";

/**
 * KOBE-956 (MWB-1): the Memory Workbench preview engine against a real database. A preview and a
 * real run's selection on the same input pick the same items in the same order; a shared view
 * never reads anyone's personal or portable memories (only counts them); every verdict; the
 * budget override; the agent's Memory setting; the vector status; the per-member rate limit.
 */
const fx = new EventStreamFixture();
let admin: Person;
let runner: Person;
let other: Person;
let team: string;
const WORD = `quokka${randomBytes(3).toString("hex")}`;
const SECRET = `secret${randomBytes(3).toString("hex")}`;
const item: Record<string, string> = {};

beforeAll(async () => {
  await fx.setup([{}], () => ({
    blobs: { objects: new MemoryObjects(), prefix: "kaiju/" },
    agents: { publishRate: { windowMs: 60_000, max: 10_000 } },
  }));
  admin = await fx.person(`adm${randomBytes(2).toString("hex")}`);
  runner = await fx.person(`run${randomBytes(2).toString("hex")}`);
  other = await fx.person(`oth${randomBytes(2).toString("hex")}`);
  team = await fx.team(`mwb-${randomBytes(3).toString("hex")}`, admin, [runner, other]);
  const s = (label: string) => `${label} ${WORD} statement`;
  item.team = await seed({ scope: "team", statement: s("Workspace fact") });
  item.team2 = await seed({ scope: "team", statement: s("Second workspace fact about it") });
  item.mine = await seed({ scope: "user", owner: runner.id, statement: s("My fact") });
  item.minePref = await seed({
    scope: "user",
    owner: runner.id,
    kind: "preference",
    statement: "I like short answers",
  });
  item.theirs = await seed({
    scope: "user",
    owner: other.id,
    statement: `${SECRET} their private ${WORD} fact`,
  });
  item.portable = await seed({ scope: "portable", owner: runner.id, statement: s("My portable") });
  item.theirPortable = await seed({
    scope: "portable",
    owner: other.id,
    statement: `${SECRET} their portable ${WORD}`,
  });
  item.site = await seed({ scope: "site", statement: s("Site fact") });
  item.policy = await seed({ scope: "site", policy: true, statement: "Never share customer data" });
  item.pinned = await seed({ scope: "team", pinned: true, statement: "Pinned note unrelated" });
  item.unrelated = await seed({ scope: "team", statement: "Nothing to do with anything" });
  item.archived = await seed({ scope: "team", statement: s("Archived fact"), status: "archived" });
  item.superseded = await seed({
    scope: "team",
    statement: s("Old fact"),
    supersededBy: item.team,
  });
  // The other member's personal notes: counted in a shared view, never read.
  const res = await other.browser.put("/v1/memory", {
    scope: "user",
    path: "MEMORY.md",
    content: `- ${SECRET} notes`,
  });
  expect(res.status, JSON.stringify(res.json)).toBeLessThan(300);
  const mine = await runner.browser.put("/v1/memory", {
    scope: "user",
    path: "MEMORY.md",
    content: Array.from({ length: 200 }, (_, i) => `- line ${i + 1}`).join("\n"),
  });
  expect(mine.status, JSON.stringify(mine.json)).toBeLessThan(300);
  const topic = await runner.browser.put("/v1/memory", {
    scope: "user",
    path: "topics/cars.md",
    content: "- parking",
  });
  expect(topic.status, JSON.stringify(topic.json)).toBeLessThan(300);
});

afterAll(() => fx.teardown());
afterEach(async () => {
  await fx.admin.query(`UPDATE teams SET settings = settings - 'memory' WHERE id = $1`, [team]);
  await clearPreviewLimit();
});

/** The engine counts every preview (20 a minute per member): tests start each case afresh. */
const clearPreviewLimit = () =>
  fx.admin.query(`DELETE FROM kobe_rate_limits WHERE key LIKE '%memory-preview:%'`);

/** One item and its first version, written as the database owner. */
async function seed(o: {
  scope: "user" | "team" | "portable" | "site";
  statement: string;
  owner?: string;
  pinned?: boolean;
  policy?: boolean;
  kind?: "fact" | "preference";
  status?: "archived";
  supersededBy?: string;
}): Promise<string> {
  const id = randomUUID();
  const actor = o.owner ?? admin.id;
  const kind = o.kind ?? (o.scope === "portable" ? "preference" : "fact");
  const status = o.supersededBy ? "superseded" : (o.status ?? "active");
  const by = o.supersededBy ?? null;
  await fx.admin.query("BEGIN");
  try {
    if (o.scope === "user" || o.scope === "team") {
      await fx.admin.query(
        `INSERT INTO semantic_memory_items (team_id, id, scope, owner_user_id, kind, pinned, status, superseded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          team,
          id,
          o.scope,
          o.scope === "user" ? o.owner : null,
          kind,
          o.pinned ?? false,
          status,
          by,
        ],
      );
      await fx.admin.query(
        `INSERT INTO semantic_memory_item_versions (team_id, item_id, version, statement, actor_user_id, actor_kind)
         VALUES ($1, $2, 1, $3, $4, 'user')`,
        [team, id, o.statement, actor],
      );
    } else if (o.scope === "portable") {
      await fx.admin.query(
        `INSERT INTO portable_memory_items (id, owner_user_id, kind, pinned) VALUES ($1, $2, $3, $4)`,
        [id, o.owner, kind, o.pinned ?? false],
      );
      await fx.admin.query(
        `INSERT INTO portable_memory_item_versions (item_id, version, statement, actor_user_id, actor_kind)
         VALUES ($1, 1, $2, $3, 'user')`,
        [id, o.statement, o.owner],
      );
    } else {
      await fx.admin.query(
        `INSERT INTO site_memory_items (id, kind, pinned, policy) VALUES ($1, $2, $3, $4)`,
        [id, kind, o.pinned ?? false, o.policy ?? false],
      );
      await fx.admin.query(
        `INSERT INTO site_memory_item_versions (item_id, version, statement, actor_user_id, actor_kind)
         VALUES ($1, 1, $2, $3, 'user')`,
        [id, o.statement, actor],
      );
    }
    await fx.admin.query("COMMIT");
  } catch (err) {
    await fx.admin.query("ROLLBACK");
    throw err;
  }
  return id;
}

const deps = (embeddings?: PreviewEmbedder): PreviewDeps => ({
  db: fx.db,
  blobs: fx.replica(0).deps.blobs,
  ...(embeddings ? { embeddings } : {}),
});

const viewerOf = (who: Person, site: Partial<PreviewViewer> = {}): PreviewViewer => ({
  userId: who.id,
  siteRole: null,
  grants: [],
  ...site,
});

const preview = (
  who: Person,
  input: Partial<PreviewInput>,
  embeddings?: PreviewEmbedder,
  site: Partial<PreviewViewer> = {},
) =>
  previewRunMemory(deps(embeddings), viewerOf(who, site), {
    teamId: team,
    viewpoint: { kind: "self" },
    prompt: `Tell me about the ${WORD}`,
    ...input,
  });

const verdictOf = (r: PreviewResult, id: string | undefined) =>
  r.candidates.find((c) => c.item.id === id)?.verdict;

/** A message run of `who` with `message` as its input (as the composer submitted it). */
async function messageRun(who: Person, message: string) {
  const runId = await fx.run(team, who);
  return withTeam(fx.db, team, async (tx) => {
    const r = await tx.execute<{ thread_id: string }>(sql`
      UPDATE runs SET input = ${message} WHERE team_id = ${team} AND id = ${runId}
      RETURNING thread_id`);
    return { runId, threadId: must(r.rows[0], "run").thread_id };
  });
}

async function createAgent(name: string, memory?: "notes_only" | "off"): Promise<string> {
  const res = await admin.browser.post("/v1/agents", {
    scope: "team",
    frontmatter: { name },
    prompt: `You are ${name}.`,
  });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const id = (res.json as { agent: { id: string } }).agent.id;
  // KOBE-1033: the Publish route refuses team agents without an Orbit evaluator; publish directly.
  const pub = await publishVersion(fx.db, { scope: "team", teamId: team }, id, admin.id);
  expect(pub.status, JSON.stringify(pub.json)).toBe(201);
  if (memory) {
    const set = await admin.browser.post(`/v1/agents/${id}/memory`, { memory });
    expect(set.status, JSON.stringify(set.json)).toBe(201);
  }
  return id;
}

describe("memory preview (KOBE-956)", () => {
  it("parity: a preview from a message picks what that message's run picks, in order", async () => {
    const message = `What do we know about the ${WORD}?`;
    const run = await messageRun(runner, message);
    const real = await withTeam(fx.db, team, (tx) =>
      buildRunSemantic(tx, { teamId: team, userId: runner.id, ...run, message, agentPlaces: true }),
    );
    const p = await preview(runner, { sourceRunId: run.runId, prompt: message });
    const ids = real?.semantic.items.map((i) => i.id) ?? [];
    expect(ids).toEqual(expect.arrayContaining([item.policy, item.pinned, item.team, item.mine]));
    expect(p.picked.map((i) => i.item.id)).toEqual(ids);
    expect(p.omittedCount).toBe(real?.semantic.omitted_count);
    expect(p.query.source).toBe("message");
    // A fresh conversation: the same as a run in a new thread with no title or earlier messages.
    const fresh = await messageRun(runner, message);
    const firstRun = await withTeam(fx.db, team, (tx) =>
      buildRunSemantic(tx, {
        teamId: team,
        userId: runner.id,
        ...fresh,
        message,
        agentPlaces: true,
      }),
    );
    const f = await preview(runner, { prompt: message });
    expect(f.picked.map((i) => i.item.id)).toEqual(firstRun?.semantic.items.map((i) => i.id));
    expect(f.rendered?.known).toContain("Never share customer data");
    expect(f.rendered?.picks).toContain(`Workspace fact ${WORD}`);
    expect(f.budget.used).toBeGreaterThan(0);
    expect(f.budget.used).toBeLessThanOrEqual(f.budget.bytes);
    expect(f.recall?.map((r) => r.item.id)).toContain(item.team);
  });

  it("a member's own view shows their personal layers, never another member's", async () => {
    const p = await preview(runner, {});
    expect(verdictOf(p, item.mine)).toBe("picked");
    expect(verdictOf(p, item.portable)).toBe("picked");
    expect(p.hidden).toBeNull();
    expect(JSON.stringify(p)).not.toContain(SECRET);
    expect(JSON.stringify(p)).not.toContain(item.theirs);
  });

  it("shared views read no personal or portable memory or personal notes: counts only", async () => {
    for (const viewpoint of [
      { kind: "all_members" as const },
      { kind: "member" as const, userId: other.id },
    ]) {
      const p = await preview(admin, { viewpoint });
      const text = JSON.stringify(p);
      for (const id of [item.mine, item.theirs, item.portable, item.theirPortable, item.minePref])
        expect(text).not.toContain(id);
      expect(text).not.toContain(SECRET);
      expect(p.candidates.every((c) => c.layer !== "user" && c.layer !== "portable")).toBe(true);
      expect(p.notes.files.every((f) => f.scope !== "user")).toBe(true);
      expect(verdictOf(p, item.team)).toBe("picked");
    }
    const all = await preview(admin, { viewpoint: { kind: "all_members" } });
    expect(all.hidden).toEqual({
      verdict: "hidden",
      personalMemories: 3,
      portableMemories: 2,
      personalNotes: 2,
    });
    const one = await preview(admin, { viewpoint: { kind: "member", userId: other.id } });
    expect(one.hidden).toMatchObject({
      personalMemories: 1,
      portableMemories: 1,
      personalNotes: 1,
    });
    const stranger = await fx.person("stranger");
    // A real person outside the Workspace and an id nobody has get the same answer.
    const outside = await preview(admin, {
      viewpoint: { kind: "member", userId: stranger.id },
    }).catch((e: unknown) => e as PreviewError);
    const unknown = await preview(admin, {
      viewpoint: { kind: "member", userId: randomUUID() },
    }).catch((e: unknown) => e as PreviewError);
    expect(outside).toMatchObject({ code: "member_not_found" });
    expect(unknown).toMatchObject({ code: "member_not_found" });
    expect((outside as PreviewError).message).toBe((unknown as PreviewError).message);
    await expect(preview(stranger, {})).rejects.toMatchObject({ code: "not_a_member" });
  });

  it("only the viewer's own messages can be a starting point", async () => {
    const theirs = await messageRun(other, "hello");
    await expect(preview(runner, { sourceRunId: theirs.runId })).rejects.toBeInstanceOf(
      PreviewError,
    );
    await expect(preview(runner, { sourceRunId: theirs.runId })).rejects.toMatchObject({
      code: "message_not_found",
    });
  });

  it("every verdict: archived, superseded, lane switched off (keywords)", async () => {
    const p = await preview(runner, { budgetKib: 4 });
    // Without vectors a candidate is read only when it can count: no match, no candidate.
    expect(verdictOf(p, item.unrelated)).toBeUndefined();
    expect(verdictOf(p, item.archived)).toBe("archived");
    expect(verdictOf(p, item.superseded)).toBe("superseded");
    expect(p.candidates.find((c) => c.item.id === item.team)?.matchedWords).toEqual([WORD]);
    const team1 = p.candidates.find((c) => c.item.id === item.team);
    expect(team1?.score?.textRank).toBeGreaterThan(0);
    expect(team1?.eligibleBy).toEqual(["keyword"]);
    await fx.admin.query(
      `UPDATE teams SET settings = jsonb_set(settings, '{memory}', $2::jsonb) WHERE id = $1`,
      [team, JSON.stringify({ site_memories_enabled: false })],
    );
    const off = await preview(runner, {});
    expect(verdictOf(off, item.site)).toBe("lane_off");
    expect(verdictOf(off, item.team)).toBe("picked");
  });

  it("did not fit: a small budget override leaves eligible items out", async () => {
    const extra: string[] = [];
    for (let i = 0; i < 40; i++)
      extra.push(
        await seed({ scope: "team", statement: `Filler ${i} ${WORD} ${"x".repeat(150)}` }),
      );
    try {
      const small = await preview(runner, { budgetKib: 4 });
      const big = await preview(runner, { budgetKib: 16 });
      expect(small.budget).toMatchObject({ bytes: 4096, overridden: true });
      expect(small.budget.used).toBeLessThanOrEqual(4096);
      expect(small.picked.length).toBeLessThan(big.picked.length);
      expect(small.candidates.filter((c) => c.verdict === "did_not_fit").length).toBeGreaterThan(0);
      expect(small.omittedCount).toBeGreaterThan(0);
      await expect(preview(runner, { budgetKib: 3 })).rejects.toMatchObject({
        code: "invalid_budget",
      });
      await expect(preview(runner, { budgetKib: 17 })).rejects.toMatchObject({
        code: "invalid_budget",
      });
    } finally {
      for (const id of extra)
        await fx.admin.query(`UPDATE semantic_memory_items SET status = 'archived' WHERE id = $1`, [
          id,
        ]);
    }
  });

  it("the agent's Memory setting applies: notes only and off keep Site Policy only", async () => {
    const notesOnly = await createAgent(`Notes ${WORD}`, "notes_only");
    const p = await preview(runner, { agent: { scope: "team", id: notesOnly } });
    expect(p.agent).toMatchObject({ setting: "notes_only", notes: true, semantic: false });
    expect(p.picked.map((i) => i.item.id)).toEqual([item.policy]);
    expect(verdictOf(p, item.team)).toBe("agent_setting");
    expect(verdictOf(p, item.mine)).toBe("agent_setting");
    expect(p.recall).toBeNull();
    expect(p.notes.files.find((f) => f.scope === "user")).toMatchObject({
      sent: true,
      lines: 200,
      cutAfterLine: null,
    });
    expect(p.notes.topics).toEqual([{ scope: "user", path: "topics/cars.md" }]);
    expect(p.query.text).toContain(`Notes ${WORD}`);
    const offAgent = await createAgent(`Off ${WORD}`, "off");
    const o = await preview(runner, { agent: { scope: "team", id: offAgent } });
    expect(o.agent).toMatchObject({ setting: "off", notes: false, semantic: false });
    expect(o.picked.map((i) => i.item.id)).toEqual([item.policy]);
    expect(o.notes.files.every((f) => !f.sent)).toBe(true);
    expect(o.notes.topics).toEqual([]);
    await expect(
      preview(runner, { agent: { scope: "team", id: randomUUID() } }),
    ).rejects.toMatchObject({ code: "agent_not_found" });
  });

  it("vector status: no model, no pgvector, over the time budget, used when waited for", async () => {
    expect((await preview(runner, {})).vectors.status).toBe("no_model");
    const skip = (skipped: "no_pgvector" | "no_model"): PreviewEmbedder => ({
      previewVector: async () => ({ skipped }),
    });
    expect((await preview(runner, {}, skip("no_pgvector"))).vectors.status).toBe("no_pgvector");
    const slow: PreviewEmbedder = {
      previewVector: (input) =>
        new Promise((resolve) =>
          setTimeout(
            () => resolve({ vector: { model: "m/x", vector: conceptVector(input.message) } }),
            200,
          ),
        ),
    };
    const late = await preview(runner, {}, slow);
    expect(late.vectors).toEqual({ status: "over_time_budget", waited: false });
    const waited = await preview(runner, { waitForVectors: true }, slow);
    expect(waited.vectors).toEqual({ status: "used", waited: true });
    // Keywords alone still pick the same items when no vectors are stored for that model.
    expect(waited.picked.map((i) => i.item.id)).toEqual(late.picked.map((i) => i.item.id));
  });

  it("not eligible: the vector leg found it, but too far in meaning and no word matched", async () => {
    const vec = (text: string) => `[${conceptVector(text).join(",")}]`;
    const setVector = (id: string | undefined, text: string) =>
      fx.admin.query(
        `UPDATE semantic_memory_item_versions
            SET embedding = $2::vector, embedding_model = 'm/x', embedding_dims = $3
          WHERE item_id = $1`,
        [id, vec(text), conceptVector(text).length],
      );
    await setVector(item.team2, "car parking garage");
    await setVector(item.unrelated, "lunch dinner coffee");
    const prompt = `Where is the car parking for the ${WORD}?`;
    const embedder: PreviewEmbedder = {
      previewVector: async (input) => ({
        vector: { model: "m/x", vector: conceptVector(input.message) },
      }),
    };
    const p = await preview(runner, { prompt, waitForVectors: true }, embedder);
    expect(p.vectors.status).toBe("used");
    const far = p.candidates.find((c) => c.item.id === item.unrelated);
    expect(far).toMatchObject({ verdict: "not_eligible", eligibleBy: [], matchedWords: [] });
    expect(far?.score?.vector?.score).toBe(0);
    const near = p.candidates.find((c) => c.item.id === item.team2);
    expect(near?.score?.vector).toMatchObject({ rank: 0, score: 1, weighted: 2 });
    expect(near?.eligibleBy).toEqual(["keyword", "meaning"]);
    expect(near?.verdict).toBe("picked");
    // Parity with vectors: the run's own leg on the same query vector picks the same, in order.
    const run = await messageRun(runner, prompt);
    const who = { teamId: team, userId: runner.id };
    const real = await withTeam(fx.db, team, (tx) =>
      buildRunSemantic(tx, {
        ...who,
        ...run,
        message: prompt,
        agentPlaces: true,
        vectorLeg: () =>
          startVectorLeg(
            fx.db,
            who,
            Promise.resolve({ model: "m/x", vector: conceptVector(prompt) }),
            5_000,
          ),
      }),
    );
    expect(p.picked.map((i) => i.item.id)).toEqual(real?.semantic.items.map((i) => i.id));
  });

  it("is rate limited per member: 20 a minute", async () => {
    const now = Date.now();
    const user = randomUUID();
    for (let i = 0; i < 20; i++)
      expect((await admitMemoryPreview(fx.db, user, now)).allowed).toBe(true);
    const refused = await admitMemoryPreview(fx.db, user, now);
    expect(refused.allowed).toBe(false);
    expect((await admitMemoryPreview(fx.db, randomUUID(), now)).allowed).toBe(true);
  });

  it("records nothing", async () => {
    const count = async () =>
      Number(
        (
          (
            await fx.admin.query(
              `SELECT (SELECT count(*) FROM run_memory_items) + (SELECT count(*) FROM run_portable_memory_items)
                    + (SELECT count(*) FROM run_site_memory_items) + (SELECT count(*) FROM runs) AS n`,
            )
          ).rows[0] as { n: string }
        ).n,
      );
    const before = await count();
    await preview(runner, {});
    expect(await count()).toBe(before);
  });
});

async function setPlacement(settings: Record<string, unknown> | null) {
  if (settings === null) {
    await fx.admin.query(`DELETE FROM site_settings WHERE key = 'memory.settings'`);
    return;
  }
  await fx.admin.query(
    `INSERT INTO site_settings (key, value) VALUES ('memory.settings', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [JSON.stringify(settings)],
  );
}

describe("memory preview: who may ask, and the run's rules (KOBE-957)", () => {
  it("the engine itself counts every preview: the 21st in a minute is refused", async () => {
    for (let i = 0; i < 20; i++) await preview(runner, {});
    const refused = await preview(runner, {}).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(PreviewError);
    expect(refused).toMatchObject({ code: "rate_limited" });
    expect((refused as PreviewError).retryAfterSeconds).toBeGreaterThan(0);
    // Every kind of preview counts against the same limit: shared views and Site layers too.
    await expect(
      previewSiteLayers(deps(), viewerOf(runner, { siteRole: "admin" }), { prompt: "x" }),
    ).rejects.toMatchObject({ code: "rate_limited" });
    // Other members are not affected.
    expect((await preview(other, {})).viewpoint).toBe("self");
  });

  it("a plain member never gets a shared view; Workspace and Site curators who are members do", async () => {
    for (const viewpoint of [
      { kind: "all_members" as const },
      { kind: "member" as const, userId: other.id },
    ]) {
      await expect(preview(runner, { viewpoint })).rejects.toMatchObject({ code: "not_allowed" });
      // A Workspace memory steward of any role.
      await fx.admin.query(
        `INSERT INTO memory_stewards (team_id, user_id, granted_by) VALUES ($1, $2, $3)`,
        [team, runner.id, admin.id],
      );
      try {
        expect((await preview(runner, { viewpoint })).viewpoint).toBe(viewpoint.kind);
      } finally {
        await fx.admin.query(`DELETE FROM memory_stewards WHERE team_id = $1 AND user_id = $2`, [
          team,
          runner.id,
        ]);
      }
      // A Site admin or Site memory steward who is a plain member (MW-13, MW-16).
      for (const site of [
        { siteRole: "admin" as const },
        { grants: ["memory_steward" as const] },
      ]) {
        expect((await preview(runner, { viewpoint }, undefined, site)).viewpoint).toBe(
          viewpoint.kind,
        );
      }
      // Another grant gives nothing.
      await expect(
        preview(runner, { viewpoint }, undefined, { grants: ["skill_reviewer"] }),
      ).rejects.toMatchObject({ code: "not_allowed" });
    }
    // A Site admin who is not a member of the Workspace cannot preview it at all (MW-16).
    const outsider = await fx.person(`out${randomBytes(2).toString("hex")}`);
    await expect(
      preview(outsider, { viewpoint: { kind: "all_members" } }, undefined, { siteRole: "admin" }),
    ).rejects.toMatchObject({ code: "not_a_member" });
  });

  it("a personal agent counts only in the viewer's own view", async () => {
    const res = await runner.browser.post("/v1/agents", {
      scope: "personal",
      frontmatter: { name: `Mine ${WORD}` },
      prompt: "You are mine.",
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const id = (res.json as { agent: { id: string } }).agent.id;
    const pub = await runner.browser.request(
      "POST",
      `/v1/agents/${id}/publish`,
      {},
      { "if-match": "*" },
    );
    expect(pub.status, JSON.stringify(pub.json)).toBe(201);
    const agent = { scope: "site" as const, id };
    expect((await preview(runner, { agent })).query.text).toContain(`Mine ${WORD}`);
    // Its owner as a curator in a shared view, and an admin viewing that member: not found.
    await expect(
      preview(runner, { agent, viewpoint: { kind: "all_members" } }, undefined, {
        siteRole: "admin",
      }),
    ).rejects.toMatchObject({ code: "agent_not_found" });
    await expect(
      preview(admin, { agent, viewpoint: { kind: "member", userId: runner.id } }),
    ).rejects.toMatchObject({ code: "agent_not_found" });
    await expect(preview(admin, { agent })).rejects.toMatchObject({ code: "agent_not_found" });
  });

  it("stable_plus_delta from a message: the thread's held set is applied as the run would", async () => {
    await setPlacement({ placement: "stable_plus_delta", stable_repick_every: 10 });
    try {
      // The thread's first message (its epoch run) was given the Workspace fact.
      const first = await messageRun(runner, `About the ${WORD}`);
      await fx.admin.query(
        `INSERT INTO run_memory_items (team_id, run_id, item_id, version) VALUES ($1, $2, $3, 1)`,
        [team, first.runId, item.team],
      );
      await fx.complete(team, first.runId);
      const second = await withTeam(fx.db, team, async (tx) => {
        const r = await tx.execute<{ id: string }>(sql`
          INSERT INTO runs (team_id, thread_id, trigger, status, started_at, input)
          VALUES (${team}, ${first.threadId}, 'user', 'running', now(), 'lorem ipsum dolor')
          RETURNING id`);
        return must(r.rows[0], "run").id;
      });
      const message = "lorem ipsum dolor";
      const real = await withTeam(fx.db, team, (tx) =>
        buildRunSemantic(tx, {
          teamId: team,
          userId: runner.id,
          threadId: first.threadId,
          runId: second,
          message,
          agentPlaces: true,
        }),
      );
      const p = await preview(runner, { sourceRunId: second, prompt: message });
      expect(p.placement).toBe("stable_plus_delta");
      const held = p.picked.filter((i) => i.item.held === true).map((i) => i.item.id);
      expect(held).toEqual([item.team]);
      expect(p.heldCount).toBe(1);
      expect(p.picked.map((i) => i.item.id)).toEqual(real?.semantic.items.map((i) => i.id));
      // A fresh conversation starts its epoch: its own picks become the held set.
      const fresh = await preview(runner, { prompt: `About the ${WORD}` });
      const picks = fresh.picked.filter((i) => !i.item.policy && !i.item.pinned);
      expect(picks.length).toBeGreaterThan(0);
      expect(fresh.heldCount).toBe(picks.length);
    } finally {
      await setPlacement(null);
    }
  });

  it("Site layers only: Policy and Site memories, for Site curators, nothing of any Workspace", async () => {
    const outsider = await fx.person(`sl${randomBytes(2).toString("hex")}`);
    for (const site of [{ siteRole: "admin" as const }, { grants: ["memory_steward" as const] }]) {
      const p = await previewSiteLayers(deps(), viewerOf(outsider, site), {
        prompt: `Tell me about the ${WORD}`,
      });
      expect(p.viewpoint).toBe("site_layers");
      expect(p.candidates.every((c) => c.layer === "policy" || c.layer === "site")).toBe(true);
      expect(p.picked.map((i) => i.item.id)).toEqual(
        expect.arrayContaining([item.policy, item.site]),
      );
      expect(p.vectors.status).toBe("no_workspace");
      expect(p.hidden).toBeNull();
      const text = JSON.stringify(p);
      for (const id of [item.team, item.mine, item.portable, item.theirs])
        expect(text).not.toContain(id);
      expect(text).not.toContain(SECRET);
    }
    await expect(
      previewSiteLayers(deps(), viewerOf(runner), { prompt: "x" }),
    ).rejects.toMatchObject({ code: "not_allowed" });
    await expect(
      previewSiteLayers(deps(), viewerOf(runner, { siteRole: "admin" }), { prompt: " " }),
    ).rejects.toMatchObject({ code: "invalid_prompt" });
  });
});
