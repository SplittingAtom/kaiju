import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-986 (EL-2, EL-4): a connector's "Let this connector ask members for input" switch and the
 * Site setting for how long a question waits, through the Site admin APIs; each change audited.
 */
let h: Harness;
let as: { admin: TestBrowser; plain: TestBrowser };
let connectorId: string;

async function audit(action: string) {
  const { rows } = await h.admin.query<{ target: Record<string, unknown> }>(
    `SELECT target FROM audit_log WHERE action = $1 ORDER BY seq`,
    [action],
  );
  return rows.map((r) => r.target);
}

beforeAll(async () => {
  h = await openHarness();
  await h.createUser("admin@el.test", "admin");
  await h.createUser("plain@el.test");
  as = { admin: await h.signIn("admin@el.test"), plain: await h.signIn("plain@el.test") };
  const { rows } = await h.admin.query<{ id: string }>(
    `INSERT INTO connectors (name, url) VALUES ('asker', 'https://mcp.example.test/mcp') RETURNING id`,
  );
  connectorId = rows[0]?.id ?? "";
}, 120_000);

afterAll(() => h?.close());

describe("connector input request settings (KOBE-986)", () => {
  it("waits 10 minutes by default; Site admins set 1-30, audited on a change", async () => {
    expect((await as.admin.get("/v1/site/settings")).json).toMatchObject({
      mcpElicitationTimeoutMinutes: 10,
    });
    for (const value of [0, 31, 2.5]) {
      const res = await as.admin.put("/v1/site/settings", { mcpElicitationTimeoutMinutes: value });
      expect(res.status, String(value)).toBe(400);
    }
    expect(
      (await as.plain.put("/v1/site/settings", { mcpElicitationTimeoutMinutes: 5 })).status,
    ).toBe(403);
    const res = await as.admin.put("/v1/site/settings", { mcpElicitationTimeoutMinutes: 3 });
    expect(res.json).toMatchObject({ mcpElicitationTimeoutMinutes: 3 });
    await as.admin.put("/v1/site/settings", { mcpElicitationTimeoutMinutes: 3 });
    expect(
      (await audit("site.settings.updated")).filter(
        (t) => t.setting === "mcp_elicitation_timeout_minutes",
      ),
    ).toEqual([{ setting: "mcp_elicitation_timeout_minutes", value: 3, previous: 10 }]);
  });

  it("turns a connector's switch off and on, audited on a change only", async () => {
    const listed = await as.admin.get("/v1/site/connectors");
    const row = (listed.json.connectors as { id: string; elicitationEnabled: boolean }[]).find(
      (c) => c.id === connectorId,
    );
    expect(row?.elicitationEnabled).toBe(true);
    const path = `/v1/site/connectors/${connectorId}/elicitation`;
    expect((await as.admin.put(path, { enabled: "no" })).status).toBe(400);
    expect((await as.plain.put(path, { enabled: false })).status).toBe(403);
    expect((await as.admin.put(path, { enabled: false })).json).toEqual({ enabled: false });
    expect((await as.admin.put(path, { enabled: false })).json).toEqual({ enabled: false });
    expect((await as.admin.put(path, { enabled: true })).json).toEqual({ enabled: true });
    expect(
      (
        await as.admin.put(`/v1/site/connectors/00000000-0000-4000-8000-000000000000/elicitation`, {
          enabled: true,
        })
      ).status,
    ).toBe(404);
    expect((await audit("mcp.connector.elicitation_set")).map((t) => t.enabled)).toEqual([
      false,
      true,
    ]);
  });
});
