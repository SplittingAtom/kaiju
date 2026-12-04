import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileVersionRetention } from "@kaiju/db";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-877 (html-iteration HI5): file version retention in the Site settings API. Defaults 50
 * versions and 30 days; Site admins change them within 1-1000 and 1-3650; each change is audited
 * as `site.settings.updated`, and the retention sweep reads the stored values.
 */
let h: Harness;
let as: { admin: TestBrowser; plain: TestBrowser };

async function updates() {
  const { rows } = await h.admin.query<{ target: Record<string, unknown> }>(
    `SELECT target FROM audit_log WHERE action = 'site.settings.updated'
        AND target->>'setting' LIKE 'file_version%' ORDER BY seq`,
  );
  return rows.map((r) => r.target);
}

beforeAll(async () => {
  h = await openHarness();
  await h.createUser("admin@fv.test", "admin");
  await h.createUser("plain@fv.test");
  as = { admin: await h.signIn("admin@fv.test"), plain: await h.signIn("plain@fv.test") };
}, 120_000);

afterAll(() => h?.close());

describe("file version retention settings (KOBE-877)", () => {
  it("shows the defaults", async () => {
    expect((await as.admin.get("/v1/site/settings")).json).toMatchObject({
      fileVersionKeepVersions: 50,
      fileVersionKeepDays: 30,
    });
  });

  it("refuses values out of range and people who are not Site admins", async () => {
    for (const body of [
      { fileVersionKeepVersions: 0 },
      { fileVersionKeepVersions: 1001 },
      { fileVersionKeepDays: 3651 },
      { fileVersionKeepDays: 1.5 },
    ]) {
      expect((await as.admin.put("/v1/site/settings", body)).status, JSON.stringify(body)).toBe(
        400,
      );
    }
    expect((await as.plain.put("/v1/site/settings", { fileVersionKeepDays: 5 })).status).toBe(403);
    expect(await updates()).toEqual([]);
  });

  it("stores a change for the sweep, audited once per changed setting", async () => {
    const res = await as.admin.put("/v1/site/settings", {
      fileVersionKeepVersions: 20,
      fileVersionKeepDays: 90,
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json).toMatchObject({ fileVersionKeepVersions: 20, fileVersionKeepDays: 90 });
    expect(await readFileVersionRetention(h.deps.database.db)).toEqual({
      keepVersions: 20,
      keepDays: 90,
    });
    // Unchanged: no new event.
    await as.admin.put("/v1/site/settings", { fileVersionKeepVersions: 20 });
    expect(await updates()).toEqual([
      { setting: "file_version_keep_versions", value: 20 },
      { setting: "file_version_keep_days", value: 90 },
    ]);
  });
});
