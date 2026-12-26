import { withTeam } from "@kaiju/db";
import { describe, expect, it } from "vitest";
import { fx, useMcpWorld, world, type World } from "../mcp/mcp.test-helpers.js";
import { loadRunResourceFacts } from "./run-mcp-resources.js";

/**
 * KOBE-1121 (RS-3): what a run's `run.start.mcp` marks as resources, read in the run resolve's
 * team transaction: only connectors with the Site switch (CR-1) and the Workspace switch (CR-3)
 * on, with `templates` only when an approved template exists (CR-2); another team sees nothing.
 */
useMcpWorld();

async function resourceWorld(site: boolean, team: boolean): Promise<World> {
  const w = await world();
  await fx.admin.query(
    `UPDATE connectors SET tools_hash = $2, resources_enabled = $3 WHERE id = $1`,
    [w.connector.id, "a".repeat(64), site],
  );
  await fx.admin.query(
    `UPDATE team_connectors SET resources_enabled = $3 WHERE team_id = $1 AND connector_id = $2`,
    [w.team, w.connector.id, team],
  );
  return w;
}

const facts = (team: string) => withTeam(fx.db, team, (tx) => loadRunResourceFacts(tx, team));

describe("loadRunResourceFacts (KOBE-1121)", () => {
  it("marks a connector only with both switches on; templates once one is approved", async () => {
    const w = await resourceWorld(true, true);
    expect(await facts(w.team)).toEqual(new Map([[w.connector.id, { templates: false }]]));
    await fx.admin.query(
      `INSERT INTO connector_resource_templates (connector_id, uri_template, definition, pinned_hash, state)
       VALUES ($1, 'db://a/{x}', '{"uriTemplate":"db://a/{x}","name":"t"}'::jsonb, $2, 'pending')`,
      [w.connector.id, "b".repeat(64)],
    );
    expect((await facts(w.team)).get(w.connector.id)).toEqual({ templates: false });
    await fx.admin.query(
      `UPDATE connector_resource_templates SET state = 'approved', approved_at = now() WHERE connector_id = $1`,
      [w.connector.id],
    );
    expect((await facts(w.team)).get(w.connector.id)).toEqual({ templates: true });
    const other = await world();
    expect((await facts(other.team)).size).toBe(0);
  });

  it("is empty while the Site or the Workspace switch is off", async () => {
    for (const [site, team] of [
      [false, true],
      [true, false],
    ] as const) {
      const w = await resourceWorld(site, team);
      expect((await facts(w.team)).size).toBe(0);
    }
  });
});
