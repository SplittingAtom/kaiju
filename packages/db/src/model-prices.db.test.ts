import { randomUUID } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDb, type KaijuDatabase } from "./client.js";
import { loadGatewayPrices, recordModelUsage, type ModelUsageRecord } from "./models/index.js";
import {
  modelCatalog,
  modelPrices,
  modelProviders,
  runUsage,
  teams,
  users,
} from "./schema/index.js";
import { withTeam } from "./with-team.js";

/**
 * KOBE-977: the effective-dated price history (`model_prices`, written by the catalog trigger),
 * the price a call used (`run_usage.price_id`), and the long-prompt tier (MP-6).
 */
let app: KaijuDatabase;
const team = randomUUID();
const userId = randomUUID();
const tag = team.slice(0, 8);
const providerId = `mp-${tag}`;
const gateway = (model: string) => `kobe-${providerId}/${model}`;

beforeAll(async () => {
  const owner = createDb(inject("ownerUrl"));
  await owner.db.insert(teams).values({ id: team, slug: `mp-${tag}`, name: "Prices" });
  await owner.close();
  app = createDb(inject("appUrl"));
  await app.db.insert(users).values({ id: userId, name: "P", email: `${userId}@p.test` });
  await app.db.insert(modelProviders).values({
    id: providerId,
    kind: "openai_compatible",
    name: "Prices test",
    baseUrl: "http://prices.invalid",
    createdBy: userId,
  });
});
afterAll(() => app.close());

const record = (over: Partial<ModelUsageRecord>): ModelUsageRecord => ({
  id: randomUUID(),
  teamId: team,
  userId,
  sandboxId: randomUUID(),
  runId: undefined,
  at: new Date(),
  route: "openai",
  model: gateway("m"),
  status: 200,
  inputTokens: 1_000_000,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  usageSource: "reported",
  durationMs: 1,
  ttfbMs: 1,
  aborted: false,
  ...over,
});

async function usageOf(id: string) {
  const [row] = await withTeam(app.db, team, (tx) =>
    tx.select().from(runUsage).where(eq(runUsage.id, id)),
  );
  return row;
}

const history = (alias: string) =>
  app.db
    .select()
    .from(modelPrices)
    .where(eq(modelPrices.alias, alias))
    .orderBy(asc(modelPrices.effectiveFrom));

describe("model_prices history", () => {
  it("records an alias's prices when added, changed or removed, and nothing else", async () => {
    const alias = `${tag}-hist`;
    await app.db.insert(modelCatalog).values({
      alias,
      providerId,
      model: "hist",
      inputUsdPerMtok: 1,
      outputUsdPerMtok: 2,
      createdBy: userId,
    });
    // A label change is not a price change.
    await app.db.update(modelCatalog).set({ label: "Hist" }).where(eq(modelCatalog.alias, alias));
    await app.db
      .update(modelCatalog)
      .set({ inputUsdPerMtok: 4, outputUsdPerMtok: 8 })
      .where(eq(modelCatalog.alias, alias));
    await app.db.delete(modelCatalog).where(eq(modelCatalog.alias, alias));
    const rows = await history(alias);
    expect(rows.map((r) => [r.inputUsdPerMtok, r.outputUsdPerMtok, r.retired])).toEqual([
      [1, 2, false],
      [4, 8, false],
      [null, null, true],
    ]);
    // The first row covers calls recorded with an earlier start time.
    const first = await app.db.execute<{ open: boolean }>(
      sql`SELECT effective_from = '-infinity' AS open FROM model_prices
           WHERE alias = ${alias} ORDER BY effective_from LIMIT 1`,
    );
    expect(first.rows[0]?.open).toBe(true);
  });

  it("is append-only for the app role", async () => {
    for (const statement of [
      sql`UPDATE model_prices SET retired = true`,
      sql`DELETE FROM model_prices`,
    ]) {
      const err = await app.db.execute(statement).then(
        () => null,
        (e: unknown) => e,
      );
      expect((err as { cause?: { code?: string } } | null)?.cause?.code).toBe("42501");
    }
  });

  it("refuses a long-prompt tier without base prices or with half its prices", async () => {
    const base = { providerId, model: "bad", createdBy: userId };
    await expect(
      app.db.insert(modelCatalog).values({
        ...base,
        alias: `${tag}-bad1`,
        longPromptTokens: 200_000,
        longInputUsdPerMtok: 6,
        longOutputUsdPerMtok: 22.5,
      }),
    ).rejects.toThrow();
    await expect(
      app.db.insert(modelCatalog).values({
        ...base,
        alias: `${tag}-bad2`,
        inputUsdPerMtok: 3,
        outputUsdPerMtok: 15,
        longPromptTokens: 200_000,
        longInputUsdPerMtok: 6,
      }),
    ).rejects.toThrow();
  });
});

describe("cost at the price in effect", () => {
  it("charges a call at the price in effect when it is recorded (database clock) and records the row", async () => {
    const alias = `${tag}-eff`;
    await app.db.insert(modelCatalog).values({
      alias,
      providerId,
      model: "eff",
      inputUsdPerMtok: 1,
      outputUsdPerMtok: 1,
      createdBy: userId,
    });
    const before = record({ model: gateway("eff") });
    await recordModelUsage(app.db, [before]);
    await app.db
      .update(modelCatalog)
      .set({ inputUsdPerMtok: 5, outputUsdPerMtok: 5 })
      .where(eq(modelCatalog.alias, alias));
    // The caller's clock may lag the database's: a call stamped a minute before the change, and
    // recorded after it, is still priced (at the new price), never left unpriced.
    const skewed = record({ model: gateway("eff"), at: new Date(Date.now() - 60_000) });
    await recordModelUsage(app.db, [skewed]);

    const [first, second] = await history(alias);
    expect(await usageOf(before.id)).toMatchObject({ costUsd: 1, priceId: first?.id });
    expect(await usageOf(skewed.id)).toMatchObject({ costUsd: 5, priceId: second?.id });
    // The change never rewrote the earlier row.
    expect((await usageOf(before.id))?.costUsd).toBe(1);
  });

  it("charges nothing once the alias is removed", async () => {
    const alias = `${tag}-gone`;
    await app.db.insert(modelCatalog).values({
      alias,
      providerId,
      model: "gone",
      inputUsdPerMtok: 1,
      outputUsdPerMtok: 1,
      createdBy: userId,
    });
    await app.db.delete(modelCatalog).where(eq(modelCatalog.alias, alias));
    const call = record({ model: gateway("gone") });
    await recordModelUsage(app.db, [call]);
    expect(await usageOf(call.id)).toMatchObject({ costUsd: null, priceId: null });
  });
});

describe("long-prompt tier (MP-6)", () => {
  const alias = `${tag}-long`;
  beforeAll(async () => {
    await app.db.insert(modelCatalog).values({
      alias,
      providerId,
      model: "long",
      inputUsdPerMtok: 3,
      outputUsdPerMtok: 15,
      cacheReadUsdPerMtok: 0.3,
      longPromptTokens: 200_000,
      longInputUsdPerMtok: 6,
      longOutputUsdPerMtok: 22.5,
      longCacheReadUsdPerMtok: 0.6,
      createdBy: userId,
    });
  });

  it("uses the base prices up to the threshold and the tier's above it", async () => {
    // Prompt = input + cache reads + cache writes = 200,000: not above the threshold.
    const atThreshold = record({
      model: gateway("long"),
      inputTokens: 100_000,
      cacheReadTokens: 100_000,
      outputTokens: 1_000,
    });
    // Prompt 200,001: every token at the tier's prices; cache writes default to its input price.
    const above = record({
      model: gateway("long"),
      inputTokens: 100_000,
      cacheReadTokens: 100_000,
      cacheWriteTokens: 1,
      outputTokens: 1_000,
    });
    await recordModelUsage(app.db, [atThreshold, above]);
    // 100000 × 3 + 100000 × 0.3 + 1000 × 15 = 345000 µ$
    expect((await usageOf(atThreshold.id))?.costUsd).toBeCloseTo(0.345, 9);
    // 100000 × 6 + 100000 × 0.6 + 1 × 6 + 1000 × 22.5 = 682506 µ$
    expect((await usageOf(above.id))?.costUsd).toBeCloseTo(0.682506, 9);
  });

  it("scales the normal cache price for a blank long-prompt cache price", async () => {
    const scaled = `${tag}-scaled`;
    await app.db.insert(modelCatalog).values({
      alias: scaled,
      providerId,
      model: "scaled",
      inputUsdPerMtok: 3,
      outputUsdPerMtok: 15,
      cacheReadUsdPerMtok: 0.3,
      longPromptTokens: 200_000,
      longInputUsdPerMtok: 6,
      longOutputUsdPerMtok: 22.5,
      createdBy: userId,
    });
    const call = record({
      model: gateway("scaled"),
      inputTokens: 1_000,
      cacheReadTokens: 300_000,
      outputTokens: 0,
    });
    await recordModelUsage(app.db, [call]);
    // Cache reads at 0.3 × 6 / 3 = 0.6 (not the long input price, 6): 1000 × 6 + 300000 × 0.6
    // = 186000 µ$.
    expect((await usageOf(call.id))?.costUsd).toBeCloseTo(0.186, 9);
  });

  it("reserves budgets at the higher of the base and tier prices", async () => {
    const prices = await loadGatewayPrices(app.db);
    expect(prices.get(gateway("long"))).toEqual({ input: 6, output: 22.5 });
  });
});
