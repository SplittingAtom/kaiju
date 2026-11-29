import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-788 (DW-1, spec delete-workspace §5.2, D22): the Site setting **Workspace deletion
 * approval** through the Site settings API. Every Site admin reads it; only the Site owner changes
 * it, and each change is audited as governance.workspace_deletion_rule.changed with the old and new
 * value.
 */
let h: Harness;
let as: { owner: TestBrowser; admin: TestBrowser; plain: TestBrowser };

async function changes() {
  const { rows } = await h.admin.query<{ target: Record<string, unknown>; team_id: string | null }>(
    `SELECT target, team_id FROM audit_log
      WHERE action = 'governance.workspace_deletion_rule.changed' ORDER BY seq`,
  );
  return rows;
}

beforeAll(async () => {
  h = await openHarness();
  await h.createUser("owner@dw.test", "owner");
  await h.createUser("admin@dw.test", "admin");
  await h.createUser("plain@dw.test");
  as = {
    owner: await h.signIn("owner@dw.test"),
    admin: await h.signIn("admin@dw.test"),
    plain: await h.signIn("plain@dw.test"),
  };
}, 120_000);

afterAll(() => h?.close());

describe("workspace deletion approval setting (KOBE-788)", () => {
  it("defaults to two Site admins and is shown to every Site admin", async () => {
    expect((await as.admin.get("/v1/site/settings")).json).toMatchObject({
      workspaceDeletionRule: "two_admins",
    });
  });

  it("refuses a Site admin who is not the owner, and other values", async () => {
    const res = await as.admin.put("/v1/site/settings", { workspaceDeletionRule: "owner_only" });
    expect(res.status).toBe(403);
    expect(res.json).toMatchObject({ code: "forbidden" });
    expect(
      (await as.plain.put("/v1/site/settings", { workspaceDeletionRule: "owner_only" })).status,
    ).toBe(403);
    expect(
      (await as.owner.put("/v1/site/settings", { workspaceDeletionRule: "anyone" })).status,
    ).toBe(400);
    expect((await as.admin.get("/v1/site/settings")).json.workspaceDeletionRule).toBe("two_admins");
    expect(await changes()).toEqual([]);
  });

  it("lets the Site owner change it, audited once per change with the old and new value", async () => {
    const res = await as.owner.put("/v1/site/settings", { workspaceDeletionRule: "owner_only" });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json).toMatchObject({ workspaceDeletionRule: "owner_only" });
    // Unchanged: no second event.
    await as.owner.put("/v1/site/settings", { workspaceDeletionRule: "owner_only" });
    await as.owner.put("/v1/site/settings", { workspaceDeletionRule: "two_admins" });
    expect(await changes()).toEqual([
      { target: { rule: "owner_only", previous: "two_admins" }, team_id: null },
      { target: { rule: "two_admins", previous: "owner_only" }, team_id: null },
    ]);
  });

  it("refuses the whole change when a Site admin sends the rule with another setting", async () => {
    const res = await as.admin.put("/v1/site/settings", {
      auditPiiRetentionHours: 24,
      workspaceDeletionRule: "owner_only",
    });
    expect(res.status).toBe(403);
    expect((await as.admin.get("/v1/site/settings")).json.auditPiiRetentionHours).toBe(12);
  });
});
