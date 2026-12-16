import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDb, type KaijuDatabase } from "./client.js";
import { recordModelUsage, type ModelUsageRecord } from "./models/index.js";
import {
  modelCatalog,
  modelProviders,
  modelSpendDaily,
  runUsage,
  runs,
  teamMembers,
  teams,
  threads,
  users,
} from "./schema/index.js";
import { withTeam } from "./with-team.js";
import { WORKSPACE_SPEND_USER_ID } from "@kaiju/protocol";

/** KOBE-43: the run_usage ledger (team table, RLS), costs at catalog prices, run attribution. */
let app: KaijuDatabase;
const teamA = randomUUID();
const teamB = randomUUID();
const userId = randomUUID();
const providerId = `u-${teamA.slice(0, 8)}`;
const priced = `${teamA.slice(0, 8)}-priced`;
const sandboxId = randomUUID();

beforeAll(async () => {
  const owner = createDb(inject("ownerUrl"));
  await owner.db.insert(teams).values([
    { id: teamA, slug: `ua-${teamA.slice(0, 8)}`, name: "Usage A" },
    { id: teamB, slug: `ub-${teamB.slice(0, 8)}`, name: "Usage B" },
  ]);
  await owner.close();
  app = createDb(inject("appUrl"));
  await app.db.insert(users).values({ id: userId, name: "U", email: `${userId}@u.test` });
  await withTeam(app.db, teamA, (tx) =>
    tx.insert(teamMembers).values({ teamId: teamA, userId, role: "member" }),
  );
  await app.db.insert(modelProviders).values({
    id: providerId,
    kind: "openai_compatible",
    name: "Usage test",
    baseUrl: "http://usage.invalid",
    createdBy: userId,
  });
  await app.db.insert(modelCatalog).values([
    {
      alias: `${priced}-a`,
      providerId,
      model: "priced",
      inputUsdPerMtok: 3,
      outputUsdPerMtok: 15,
      cacheReadUsdPerMtok: 0.3,
      createdBy: userId,
    },
    // A second alias for the same model with a higher output price: the higher price counts.
    {
      alias: `${priced}-b`,
      providerId,
      model: "priced",
      inputUsdPerMtok: 3,
      outputUsdPerMtok: 20,
      createdBy: userId,
    },
    { alias: `${priced}-free`, providerId, model: "unpriced", createdBy: userId },
  ]);
});
afterAll(() => app.close());

const record = (over: Partial<ModelUsageRecord> = {}): ModelUsageRecord => ({
  id: randomUUID(),
  teamId: teamA,
  userId,
  sandboxId,
  runId: undefined,
  at: new Date(),
  route: "openai",
  model: `kobe-${providerId}/priced`,
  status: 200,
  inputTokens: 1_000,
  outputTokens: 2_000,
  cacheReadTokens: 10_000,
  cacheWriteTokens: 0,
  usageSource: "reported",
  durationMs: 1234,
  ttfbMs: 100,
  aborted: false,
  ...over,
});

describe("recordModelUsage", () => {
  it("prices a call at the alias giving the highest cost; cache reads at their own price", async () => {
    await recordModelUsage(app.db, [record({ sandboxId: randomUUID() })]);
    const rows = await withTeam(app.db, teamA, (tx) =>
      tx.select().from(runUsage).where(eq(runUsage.teamId, teamA)),
    );
    const row = rows.at(-1);
    // KOBE-977: each alias's prices as a set, the costlier counts. Alias a: 1000 × 3 + 2000 × 15
    // + 10000 × 0.3 = 36000 µ$; alias b (cache reads at its input price): 1000 × 3 + 2000 × 20
    // + 10000 × 3 = 73000 µ$ = $0.073.
    expect(row?.costUsd).toBeCloseTo(0.073, 9);
    expect(row).toMatchObject({ inputTokens: 1000, outputTokens: 2000, usageSource: "reported" });
  });

  it("leaves the cost empty for a model without prices but keeps the tokens", async () => {
    const sb = randomUUID();
    await recordModelUsage(app.db, [
      record({ sandboxId: sb, model: `kobe-${providerId}/unpriced` }),
    ]);
    const [row] = await withTeam(app.db, teamA, (tx) =>
      tx.select().from(runUsage).where(eq(runUsage.sandboxId, sb)),
    );
    expect(row?.costUsd).toBeNull();
    expect(row?.outputTokens).toBe(2000);
  });

  it("attributes the run's thread and agent, and keeps the row when the run is gone", async () => {
    const { runId, threadId } = await withTeam(app.db, teamA, async (tx) => {
      const [thread] = await tx
        .insert(threads)
        .values({ teamId: teamA, ownerUserId: userId })
        .returning({ id: threads.id });
      if (!thread) throw new Error("no thread");
      const [run] = await tx
        .insert(runs)
        .values({ teamId: teamA, threadId: thread.id, trigger: "user", status: "queued" })
        .returning({ id: runs.id });
      if (!run) throw new Error("no run");
      return { runId: run.id, threadId: thread.id };
    });
    const sb = randomUUID();
    await recordModelUsage(app.db, [record({ sandboxId: sb, runId })]);
    // The thread is purged (D18): the ledger keeps the spend.
    await withTeam(app.db, teamA, (tx) => tx.delete(threads).where(eq(threads.id, threadId)));
    const [row] = await withTeam(app.db, teamA, (tx) =>
      tx.select().from(runUsage).where(eq(runUsage.sandboxId, sb)),
    );
    expect(row).toMatchObject({ runId, threadId, agentId: null });
  });

  it("is idempotent per record id: flushing the same record twice writes one row", async () => {
    const sb = randomUUID();
    const rec = record({ sandboxId: sb });
    const first = await recordModelUsage(app.db, [rec]);
    const second = await recordModelUsage(app.db, [rec]);
    expect([first, second]).toEqual([1, 0]);
    const rows = await withTeam(app.db, teamA, (tx) =>
      tx.select().from(runUsage).where(eq(runUsage.sandboxId, sb)),
    );
    expect(rows).toHaveLength(1);
  });

  it("writes each team's rows under its own RLS context; another team never sees them", async () => {
    const sbA = randomUUID();
    const sbB = randomUUID();
    const written = await recordModelUsage(app.db, [
      record({ sandboxId: sbA }),
      record({ teamId: teamB, sandboxId: sbB }),
    ]);
    expect(written).toBe(2);
    const seenByB = await withTeam(app.db, teamB, (tx) =>
      tx.select({ sandboxId: runUsage.sandboxId }).from(runUsage),
    );
    expect(seenByB.map((r) => r.sandboxId)).toEqual([sbB]);
  });

  it("is append-only for the app role: rows cannot be changed or removed (KOBE-43 review)", async () => {
    const sb = randomUUID();
    await recordModelUsage(app.db, [record({ sandboxId: sb })]);
    const update = await withTeam(app.db, teamA, (tx) =>
      tx.update(runUsage).set({ inputTokens: 0 }).where(eq(runUsage.sandboxId, sb)),
    ).catch((e: unknown) => e);
    expect((update as { cause?: { code?: string } }).cause?.code).toBe("42501");
    const del = await withTeam(app.db, teamA, (tx) =>
      tx.delete(runUsage).where(eq(runUsage.sandboxId, sb)),
    ).catch((e: unknown) => e);
    expect((del as { cause?: { code?: string } }).cause?.code).toBe("42501");
  });

  it("has the reasoning split columns (KOBE-557): reasoning_tokens null and reasoning_estimated false by default", async () => {
    const sb = randomUUID();
    await recordModelUsage(app.db, [record({ sandboxId: sb })]);
    const [row] = await withTeam(app.db, teamA, (tx) =>
      tx.select().from(runUsage).where(eq(runUsage.sandboxId, sb)),
    );
    expect(row).toMatchObject({ reasoningTokens: null, reasoningEstimated: false });
    const id = randomUUID();
    await withTeam(app.db, teamA, (tx) =>
      tx.insert(runUsage).values({
        teamId: teamA,
        id,
        userId,
        sandboxId: randomUUID(),
        route: "openai",
        model: `kobe-${providerId}/priced`,
        status: 200,
        outputTokens: 50,
        reasoningTokens: 40,
        reasoningEstimated: true,
        usageSource: "reported",
        durationMs: 1,
      }),
    );
    const [set] = await withTeam(app.db, teamA, (tx) =>
      tx
        .select()
        .from(runUsage)
        .where(and(eq(runUsage.teamId, teamA), eq(runUsage.id, id))),
    );
    expect(set).toMatchObject({ reasoningTokens: 40, reasoningEstimated: true });
  });

  it("writes the reasoning split (KOBE-557), clamped to the output count; unknown stays null", async () => {
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
    await recordModelUsage(app.db, [
      record({ sandboxId: a, outputTokens: 100, reasoningTokens: 40, reasoningEstimated: false }),
      record({ sandboxId: b, outputTokens: 100, reasoningTokens: 900, reasoningEstimated: true }),
      record({ sandboxId: c, reasoningTokens: null, reasoningEstimated: true }),
    ]);
    const rows = await withTeam(app.db, teamA, (tx) =>
      tx
        .select({
          sandboxId: runUsage.sandboxId,
          reasoningTokens: runUsage.reasoningTokens,
          reasoningEstimated: runUsage.reasoningEstimated,
        })
        .from(runUsage)
        .where(eq(runUsage.teamId, teamA)),
    );
    const of = (sb: string) => rows.find((r) => r.sandboxId === sb);
    expect(of(a)).toMatchObject({ reasoningTokens: 40, reasoningEstimated: false });
    expect(of(b)).toMatchObject({ reasoningTokens: 100, reasoningEstimated: true });
    expect(of(c)).toMatchObject({ reasoningTokens: null, reasoningEstimated: false });
  });

  it("clamps absurd counts instead of failing the batch", async () => {
    const sb = randomUUID();
    await recordModelUsage(app.db, [
      record({ sandboxId: sb, inputTokens: 1e12, outputTokens: -5, durationMs: -1 }),
    ]);
    const [row] = await withTeam(app.db, teamA, (tx) =>
      tx.select().from(runUsage).where(eq(runUsage.sandboxId, sb)),
    );
    expect(row).toMatchObject({ inputTokens: 2_000_000_000, outputTokens: 0, durationMs: 0 });
  });

  it("records a server call (KOBE-234): its kind, no sandbox, the triggering run's thread; budgets count it", async () => {
    const { runId, threadId } = await withTeam(app.db, teamA, async (tx) => {
      const [thread] = await tx
        .insert(threads)
        .values({ teamId: teamA, ownerUserId: userId })
        .returning({ id: threads.id });
      if (!thread) throw new Error("no thread");
      const [run] = await tx
        .insert(runs)
        .values({
          teamId: teamA,
          threadId: thread.id,
          trigger: "user",
          status: "completed",
          endedAt: new Date(),
        })
        .returning({ id: runs.id });
      if (!run) throw new Error("no run");
      return { runId: run.id, threadId: thread.id };
    });
    const spent = async () => {
      const [r] = await withTeam(app.db, teamA, (tx) =>
        tx
          .select({ tokens: sql<string>`COALESCE(sum(${modelSpendDaily.tokens}), 0)` })
          .from(modelSpendDaily)
          .where(and(eq(modelSpendDaily.teamId, teamA), eq(modelSpendDaily.userId, userId))),
      );
      return Number(r?.tokens ?? 0);
    };
    const before = await spent();
    const id = randomUUID();
    await recordModelUsage(app.db, [record({ id, sandboxId: undefined, runId, kind: "title" })]);
    // The spend counters (what budgets read, KOBE-286) count it like any call.
    expect((await spent()) - before).toBe(13_000);
    const [row] = await withTeam(app.db, teamA, (tx) =>
      tx.select().from(runUsage).where(eq(runUsage.id, id)),
    );
    expect(row).toMatchObject({ kind: "title", sandboxId: null, runId, threadId });
    expect(row?.costUsd).toBeGreaterThan(0);
  });

  it("defaults to kind run; refuses a run row without a sandbox and a server row with one or without a run", async () => {
    const sb = randomUUID();
    await recordModelUsage(app.db, [record({ sandboxId: sb })]);
    const [row] = await withTeam(app.db, teamA, (tx) =>
      tx.select().from(runUsage).where(eq(runUsage.sandboxId, sb)),
    );
    expect(row?.kind).toBe("run");
    const shape = async (over: Partial<ModelUsageRecord>) =>
      (
        (await recordModelUsage(app.db, [record(over)]).catch((e: unknown) => e)) as {
          cause?: { code?: string; constraint?: string };
        }
      ).cause;
    expect(await shape({ sandboxId: undefined })).toMatchObject({
      code: "23514",
      constraint: "run_usage_kind_shape",
    });
    expect(await shape({ kind: "followups", runId: randomUUID() })).toMatchObject({
      code: "23514",
      constraint: "run_usage_kind_shape",
    });
    expect(await shape({ kind: "followups", sandboxId: undefined })).toMatchObject({
      code: "23514",
      constraint: "run_usage_kind_shape",
    });
  });

  it("takes the skill eval kinds (KOBE-326): eval_judge as a server call, eval as a sandbox call", async () => {
    const runId = randomUUID();
    const judge = randomUUID();
    const sb = randomUUID();
    await recordModelUsage(app.db, [
      record({ id: judge, sandboxId: undefined, runId, kind: "eval_judge" }),
      record({ sandboxId: sb, runId, kind: "eval" }),
    ]);
    const rows = await withTeam(app.db, teamA, (tx) =>
      tx
        .select({ kind: runUsage.kind, sandboxId: runUsage.sandboxId })
        .from(runUsage)
        .where(and(eq(runUsage.teamId, teamA), eq(runUsage.runId, runId))),
    );
    expect(rows.map((r) => [r.kind, r.sandboxId]).sort()).toEqual([
      ["eval", sb],
      ["eval_judge", null],
    ]);
    const shape = async (over: Partial<ModelUsageRecord>) =>
      (
        (await recordModelUsage(app.db, [record(over)]).catch((e: unknown) => e)) as {
          cause?: { constraint?: string };
        }
      ).cause?.constraint;
    expect(await shape({ kind: "eval_judge", runId })).toBe("run_usage_kind_shape");
    expect(await shape({ kind: "eval_judge", sandboxId: undefined })).toBe("run_usage_kind_shape");
    expect(await shape({ kind: "eval", sandboxId: undefined, runId })).toBe("run_usage_kind_shape");
    expect(await shape({ kind: "judge" as "eval", sandboxId: undefined, runId })).toBe(
      "run_usage_kind",
    );
  });

  it("takes a skill_manifest row with no sandbox and no run, and no other kind without a run (KOBE-564)", async () => {
    const id = randomUUID();
    await recordModelUsage(app.db, [
      record({ id, sandboxId: undefined, runId: undefined, kind: "skill_manifest" }),
    ]);
    const [row] = await withTeam(app.db, teamA, (tx) =>
      tx.select().from(runUsage).where(eq(runUsage.id, id)),
    );
    expect(row).toMatchObject({
      kind: "skill_manifest",
      sandboxId: null,
      runId: null,
      threadId: null,
      userId,
    });
    // Budgets count it like any call (its member's lines).
    expect(row?.costUsd).toBeGreaterThan(0);
    const shape = async (over: Partial<ModelUsageRecord>) =>
      (
        (await recordModelUsage(app.db, [record(over)]).catch((e: unknown) => e)) as {
          cause?: { constraint?: string };
        }
      ).cause?.constraint;
    // A manifest call never names a run or a sandbox; the run-bound kinds still need their run.
    expect(await shape({ kind: "skill_manifest", sandboxId: undefined, runId: randomUUID() })).toBe(
      "run_usage_kind_shape",
    );
    expect(await shape({ kind: "skill_manifest", runId: undefined })).toBe("run_usage_kind_shape");
    expect(await shape({ kind: "title", sandboxId: undefined, runId: undefined })).toBe(
      "run_usage_kind_shape",
    );
  });

  it("takes a memory_learn row as a server call bound to a run (KOBE-389, for KOBE-390)", async () => {
    const id = randomUUID();
    const runId = randomUUID();
    await recordModelUsage(app.db, [
      record({ id, sandboxId: undefined, runId, kind: "memory_learn" }),
    ]);
    const [row] = await withTeam(app.db, teamA, (tx) =>
      tx.select().from(runUsage).where(eq(runUsage.id, id)),
    );
    expect(row).toMatchObject({ kind: "memory_learn", sandboxId: null, runId, userId });
    expect(row?.costUsd).toBeGreaterThan(0);
    const shape = async (over: Partial<ModelUsageRecord>) =>
      (
        (await recordModelUsage(app.db, [record(over)]).catch((e: unknown) => e)) as {
          cause?: { constraint?: string };
        }
      ).cause?.constraint;
    // Never without its run, never with a sandbox.
    expect(await shape({ kind: "memory_learn", sandboxId: undefined, runId: undefined })).toBe(
      "run_usage_kind_shape",
    );
    expect(await shape({ kind: "memory_learn", runId })).toBe("run_usage_kind_shape");
  });

  it("takes a memory_embed row as a server call with or without a run (KOBE-409)", async () => {
    const runId = randomUUID();
    const withRun = randomUUID();
    const runless = randomUUID();
    await recordModelUsage(app.db, [
      record({ id: withRun, sandboxId: undefined, runId, kind: "memory_embed" }),
      record({ id: runless, sandboxId: undefined, runId: undefined, kind: "memory_embed" }),
    ]);
    const rows = await withTeam(app.db, teamA, (tx) =>
      tx
        .select({ id: runUsage.id, runId: runUsage.runId })
        .from(runUsage)
        .where(and(eq(runUsage.teamId, teamA), eq(runUsage.kind, "memory_embed"))),
    );
    expect(new Map(rows.map((r) => [r.id, r.runId]))).toEqual(
      new Map([
        [withRun, runId],
        [runless, null],
      ]),
    );
    const shape = async (over: Partial<ModelUsageRecord>) =>
      (
        (await recordModelUsage(app.db, [record(over)]).catch((e: unknown) => e)) as {
          cause?: { constraint?: string };
        }
      ).cause?.constraint;
    // Never with a sandbox.
    expect(await shape({ kind: "memory_embed", runId })).toBe("run_usage_kind_shape");
  });

  it("takes a smart_starters row with no sandbox and no run, and never with either (KOBE-894)", async () => {
    const id = randomUUID();
    await recordModelUsage(app.db, [
      record({ id, sandboxId: undefined, runId: undefined, kind: "smart_starters" }),
    ]);
    const [row] = await withTeam(app.db, teamA, (tx) =>
      tx.select().from(runUsage).where(eq(runUsage.id, id)),
    );
    expect(row).toMatchObject({ kind: "smart_starters", sandboxId: null, runId: null, userId });
    expect(row?.costUsd).toBeGreaterThan(0);
    const shape = async (over: Partial<ModelUsageRecord>) =>
      (
        (await recordModelUsage(app.db, [record(over)]).catch((e: unknown) => e)) as {
          cause?: { constraint?: string };
        }
      ).cause?.constraint;
    expect(await shape({ kind: "smart_starters", sandboxId: undefined, runId: randomUUID() })).toBe(
      "run_usage_kind_shape",
    );
    expect(await shape({ kind: "smart_starters", runId: undefined })).toBe("run_usage_kind_shape");
  });

  it("takes a skill_trigger_test row with no sandbox and no run, booked on the member (KOBE-964)", async () => {
    const id = randomUUID();
    await recordModelUsage(app.db, [
      record({ id, sandboxId: undefined, runId: undefined, kind: "skill_trigger_test" }),
    ]);
    const [row] = await withTeam(app.db, teamA, (tx) =>
      tx.select().from(runUsage).where(eq(runUsage.id, id)),
    );
    expect(row).toMatchObject({ kind: "skill_trigger_test", sandboxId: null, runId: null, userId });
    const shape = async (over: Partial<ModelUsageRecord>) =>
      (
        (await recordModelUsage(app.db, [record(over)]).catch((e: unknown) => e)) as {
          cause?: { constraint?: string };
        }
      ).cause?.constraint;
    expect(
      await shape({ kind: "skill_trigger_test", sandboxId: undefined, runId: randomUUID() }),
    ).toBe("run_usage_kind_shape");
    expect(await shape({ kind: "skill_trigger_test", runId: undefined })).toBe(
      "run_usage_kind_shape",
    );
  });

  it("takes a context_starters row with no sandbox and no run, booked on the member (KOBE-1001)", async () => {
    const id = randomUUID();
    await recordModelUsage(app.db, [
      record({ id, sandboxId: undefined, runId: undefined, kind: "context_starters" }),
    ]);
    const [row] = await withTeam(app.db, teamA, (tx) =>
      tx.select().from(runUsage).where(eq(runUsage.id, id)),
    );
    expect(row).toMatchObject({ kind: "context_starters", sandboxId: null, runId: null, userId });
    const shape = async (over: Partial<ModelUsageRecord>) =>
      (
        (await recordModelUsage(app.db, [record(over)]).catch((e: unknown) => e)) as {
          cause?: { constraint?: string };
        }
      ).cause?.constraint;
    expect(
      await shape({ kind: "context_starters", sandboxId: undefined, runId: randomUUID() }),
    ).toBe("run_usage_kind_shape");
  });

  it("books smart_starters spend on the Workspace's own row, never the member's (KOBE-894)", async () => {
    const calls = async () =>
      new Map(
        (
          await withTeam(app.db, teamB, (tx) =>
            tx
              .select({ userId: modelSpendDaily.userId, calls: modelSpendDaily.calls })
              .from(modelSpendDaily)
              .where(eq(modelSpendDaily.teamId, teamB)),
          )
        ).map((r) => [r.userId, r.calls]),
      );
    const before = await calls();
    await recordModelUsage(app.db, [
      record({ teamId: teamB, sandboxId: undefined, runId: undefined, kind: "smart_starters" }),
      record({ teamId: teamB, sandboxId: undefined, runId: undefined, kind: "skill_manifest" }),
    ]);
    const after = await calls();
    expect(
      (after.get(WORKSPACE_SPEND_USER_ID) ?? 0) - (before.get(WORKSPACE_SPEND_USER_ID) ?? 0),
    ).toBe(1);
    expect((after.get(userId) ?? 0) - (before.get(userId) ?? 0)).toBe(1);
  });

  it("adds the kind CHECKs NOT VALID: no scan of the ledger under the migration's lock (0099)", async () => {
    const res = await app.db.execute<{ conname: string; convalidated: boolean }>(sql`
      SELECT conname, convalidated FROM pg_constraint
       WHERE conrelid = 'public.run_usage'::regclass AND conname LIKE 'run_usage_kind%'
       ORDER BY conname`);
    expect(res.rows).toEqual([
      { conname: "run_usage_kind", convalidated: false },
      { conname: "run_usage_kind_shape", convalidated: false },
    ]);
  });
});
