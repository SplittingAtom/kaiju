import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-1067: a connector's tool exposure (Automatic, Direct, Deferred) through the Site admin API:
 * listed with the connector, set by Site admins only, audited on a change.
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
  await h.createUser("admin@te.test", "admin");
  await h.createUser("plain@te.test");
  as = { admin: await h.signIn("admin@te.test"), plain: await h.signIn("plain@te.test") };
  const { rows } = await h.admin.query<{ id: string }>(
    `INSERT INTO connectors (name, url) VALUES ('many-tools', 'https://mcp.example.test/mcp') RETURNING id`,
  );
  connectorId = rows[0]?.id ?? "";
}, 120_000);

afterAll(() => h?.close());

describe("connector tool exposure setting (KOBE-1067)", () => {
  it("is Automatic by default; Site admins set it, audited on a change only", async () => {
    const listed = await as.admin.get("/v1/site/connectors");
    const row = (listed.json.connectors as { id: string; toolExposure: string }[]).find(
      (c) => c.id === connectorId,
    );
    expect(row?.toolExposure).toBe("auto");
    const path = `/v1/site/connectors/${connectorId}/tool-exposure`;
    expect((await as.admin.put(path, { tool_exposure: "codemode" })).status).toBe(400);
    expect((await as.admin.put(path, { toolExposure: "direct" })).status).toBe(400);
    expect((await as.plain.put(path, { tool_exposure: "direct" })).status).toBe(403);
    expect((await as.admin.put(path, { tool_exposure: "deferred" })).json).toEqual({
      tool_exposure: "deferred",
    });
    expect((await as.admin.put(path, { tool_exposure: "deferred" })).json).toEqual({
      tool_exposure: "deferred",
    });
    expect((await as.admin.put(path, { tool_exposure: "direct" })).json).toEqual({
      tool_exposure: "direct",
    });
    expect(
      (
        await as.admin.put(
          `/v1/site/connectors/00000000-0000-4000-8000-000000000000/tool-exposure`,
          { tool_exposure: "auto" },
        )
      ).status,
    ).toBe(404);
    expect(await audit("mcp.connector.tool_exposure_set")).toEqual([
      { connectorId, name: "many-tools", previous: "auto", toolExposure: "deferred" },
      { connectorId, name: "many-tools", previous: "deferred", toolExposure: "direct" },
    ]);
    const after = await as.admin.get(`/v1/site/connectors/${connectorId}`);
    expect(after.json).toMatchObject({ connector: { toolExposure: "direct" } });
  });

  it("refuses a value the column does not allow, even past the API", async () => {
    await expect(
      h.admin.query(`UPDATE connectors SET tool_exposure = 'codemode' WHERE id = $1`, [
        connectorId,
      ]),
    ).rejects.toThrow(/connectors_tool_exposure/);
  });
});
