import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-1172 (AU-E, decision AU-3): the Site setting **Agent question wait** through the Site
 * admin API: 30 minutes by default, 1-60 whole minutes, Site admins only, audited on a change.
 */
let h: Harness;
let as: { admin: TestBrowser; plain: TestBrowser };

beforeAll(async () => {
  h = await openHarness();
  await h.createUser("admin@aqw.test", "admin");
  await h.createUser("plain@aqw.test");
  as = { admin: await h.signIn("admin@aqw.test"), plain: await h.signIn("plain@aqw.test") };
}, 120_000);

afterAll(() => h?.close());

describe("Agent question wait (KOBE-1172)", () => {
  it("waits 30 minutes by default; Site admins set 1-60, audited on a change", async () => {
    expect((await as.admin.get("/v1/site/settings")).json).toMatchObject({
      agentQuestionWaitMinutes: 30,
    });
    for (const value of [0, 61, 2.5, "10"]) {
      const res = await as.admin.put("/v1/site/settings", { agentQuestionWaitMinutes: value });
      expect(res.status, String(value)).toBe(400);
    }
    expect((await as.plain.put("/v1/site/settings", { agentQuestionWaitMinutes: 5 })).status).toBe(
      403,
    );
    for (const value of [1, 60, 60]) {
      const res = await as.admin.put("/v1/site/settings", { agentQuestionWaitMinutes: value });
      expect(res.json).toMatchObject({ agentQuestionWaitMinutes: value });
    }
    const { rows } = await h.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE action = 'site.settings.updated'
         AND target->>'setting' = 'agent_question_wait_minutes' ORDER BY seq`,
    );
    expect(rows.map((r) => r.target)).toEqual([
      { setting: "agent_question_wait_minutes", value: 1, previous: 30 },
      { setting: "agent_question_wait_minutes", value: 60, previous: 1 },
    ]);
  });
});
