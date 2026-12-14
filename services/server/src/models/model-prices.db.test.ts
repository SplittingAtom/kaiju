import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-977: catalog prices with a long-prompt tier, their audit and history, suggestions from
 * the models.dev list, and the Site admin's refresh through the (faked) egress proxy.
 */
const MODELS = "/v1/site/models";
const PROVIDER_SECRET = "p".repeat(40);
let h: Harness;
let admin: TestBrowser;
let member: TestBrowser;
let fetched: string[] = [];
let answer: () => Promise<Buffer> = () => Promise.reject(new Error("unreachable"));

async function audit(action: string) {
  const { rows } = await h.admin.query<{ target: Record<string, unknown> }>(
    `SELECT target FROM audit_log WHERE action = $1 ORDER BY seq`,
    [action],
  );
  return rows.map((r) => r.target);
}

beforeAll(async () => {
  h = await openHarness({ models: { providerKeySecrets: [PROVIDER_SECRET] } }, () => ({
    modelPriceFetcher: (url: string) => {
      fetched.push(url);
      return answer();
    },
  }));
  await h.createUser("admin@prices.test", "admin");
  await h.createUser("member@prices.test");
  admin = await h.signIn("admin@prices.test");
  member = await h.signIn("member@prices.test");
  const res = await admin.post(`${MODELS}/providers`, {
    kind: "anthropic",
    name: "Anthropic",
    api_key: "sk-ant-prices-0001",
  });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
}, 120_000);
afterAll(() => h.close());

const LONG = {
  threshold_tokens: 200_000,
  input_usd_per_mtok: 6,
  output_usd_per_mtok: 22.5,
  cache_read_usd_per_mtok: 0.6,
};

describe("catalog prices with a long-prompt tier", () => {
  it("saves and lists the tier, and audits the prices before and after", async () => {
    const add = await admin.post(`${MODELS}/catalog`, {
      alias: "sonnet",
      provider_id: "anthropic",
      model: "claude-sonnet-4-5",
      input_usd_per_mtok: 3,
      output_usd_per_mtok: 15,
      long_prompt: LONG,
    });
    expect(add.status, JSON.stringify(add.json)).toBe(201);
    expect(add.json.model.long_prompt).toEqual({ ...LONG, cache_write_usd_per_mtok: null });

    const patch = await admin.patch(`${MODELS}/catalog/sonnet`, { output_usd_per_mtok: 16 });
    expect(patch.status).toBe(200);
    // Leaving `long_prompt` out keeps it.
    expect(patch.json.model.long_prompt).toMatchObject({ threshold_tokens: 200_000 });

    // The audit names the history row each change started; the amounts are there (KOBE-43).
    const events = await audit("models.catalog.changed");
    const history = await h.admin.query<{ id: string; output: string }>(
      `SELECT id, output_usd_per_mtok::text AS output FROM model_prices WHERE alias = 'sonnet'
        ORDER BY effective_from`,
    );
    expect(history.rows.map((r) => Number(r.output))).toEqual([15, 16]);
    expect(events.at(-2)).toMatchObject({
      change: "added",
      pricesChanged: true,
      priceId: history.rows[0]?.id,
    });
    expect(events.at(-1)).toMatchObject({
      change: "updated",
      pricesChanged: true,
      priceId: history.rows[1]?.id,
    });
    expect(JSON.stringify(events)).not.toContain("22.5");
  });

  it("removes the tier with null and refuses one without base prices", async () => {
    const cleared = await admin.patch(`${MODELS}/catalog/sonnet`, { long_prompt: null });
    expect(cleared.json.model.long_prompt).toBeNull();
    const bad = await admin.post(`${MODELS}/catalog`, {
      alias: "no-base",
      provider_id: "anthropic",
      model: "claude-x",
      long_prompt: LONG,
    });
    expect(bad.status).toBe(400);
    expect(bad.json.code).toBe("partial_prices");
    const tooSmall = await admin.post(`${MODELS}/catalog`, {
      alias: "small",
      provider_id: "anthropic",
      model: "claude-x",
      input_usd_per_mtok: 1,
      output_usd_per_mtok: 1,
      long_prompt: { ...LONG, threshold_tokens: 10 },
    });
    expect(tooSmall.status).toBe(400);
  });
});

describe("price suggestions", () => {
  it("are for site admins only", async () => {
    const res = await member.get(`${MODELS}/price-suggestion?provider_id=anthropic&model=x`);
    expect(res.status).toBe(403);
  });

  it("come from the bundled models.dev list, matched on provider and model id", async () => {
    const res = await admin.get(
      `${MODELS}/price-suggestion?provider_id=anthropic&model=claude-sonnet-4-6`,
    );
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json.list.kind).toBe("bundled");
    expect(res.json.suggestion).toMatchObject({
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      input_usd_per_mtok: expect.any(Number),
      output_usd_per_mtok: expect.any(Number),
    });
    const none = await admin.get(`${MODELS}/price-suggestion?provider_id=anthropic&model=nope`);
    expect(none.json.suggestion).toBeNull();
    const unknown = await admin.get(`${MODELS}/price-suggestion?provider_id=openai&model=x`);
    expect(unknown.status).toBe(404);
  });
});

describe("Refresh prices (MP-3)", () => {
  it("is off until the Site egress ceiling allows models.dev", async () => {
    const listed = await admin.get(MODELS);
    expect(listed.json.price_list).toMatchObject({
      kind: "bundled",
      refresh: { available: false, reason: "host_not_allowed" },
    });
    fetched = [];
    const res = await admin.post(`${MODELS}/price-list/refresh`);
    expect(res.status).toBe(409);
    expect(res.json.code).toBe("price_host_not_allowed");
    expect(fetched).toEqual([]);
    expect((await audit("models.prices.refreshed")).at(-1)).toMatchObject({
      outcome: "not_allowed",
    });
  });

  it("stores the reduced list and suggests from it once allowed", async () => {
    await h.admin.query(
      `INSERT INTO egress_domains (domain, in_ceiling) VALUES ('models.dev', true)`,
    );
    answer = async () =>
      Buffer.from(
        JSON.stringify({
          anthropic: {
            models: { "claude-sonnet-4-5": { cost: { input: 2, output: 10 }, extra: "dropped" } },
          },
        }),
      );
    const res = await admin.post(`${MODELS}/price-list/refresh`);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json).toMatchObject({ providers: 1, models: 1, price_list: { kind: "refreshed" } });
    expect(fetched).toEqual(["https://models.dev/api.json"]);
    const s = await admin.get(
      `${MODELS}/price-suggestion?provider_id=anthropic&model=claude-sonnet-4-5`,
    );
    expect(s.json.suggestion).toMatchObject({ input_usd_per_mtok: 2, output_usd_per_mtok: 10 });
    expect(s.json.list.kind).toBe("refreshed");
    expect((await audit("models.prices.refreshed")).at(-1)).toEqual({
      outcome: "ok",
      providers: 1,
      models: 1,
    });
  });

  it("keeps the current list when models.dev fails", async () => {
    answer = () => Promise.reject(new Error("tunnel refused"));
    const res = await admin.post(`${MODELS}/price-list/refresh`);
    expect(res.status).toBe(503);
    expect((await admin.get(MODELS)).json.price_list.kind).toBe("refreshed");
  });
});
