import pg from "pg";
import { withTeam } from "@kaiju/db";
import { describe, expect, it } from "vitest";
import { fx, useMcpWorld, world } from "../mcp/mcp.test-helpers.js";
import { enableConnector } from "../testing/mcp-fixtures.js";
import { loadTeamConnectorRows } from "./run-mcp.js";

/**
 * KOBE-1153: a run start reads the team's connectors with their tools snapshots. The snapshot is
 * sent and parsed only when this server has not parsed that exact content before (keyed by its
 * SHA-256, computed in the same statement); a changed snapshot is read and parsed again.
 */
useMcpWorld();

const rows = (team: string) => withTeam(fx.db, team, (tx) => loadTeamConnectorRows(tx, team));

/** The `tools_snapshot` values Postgres sent back while `fn` ran (null: not sent). */
async function sentSnapshots(fn: () => Promise<unknown>): Promise<unknown[]> {
  const sent: unknown[] = [];
  const original = pg.Client.prototype.query;
  const patched = function (this: pg.Client, ...args: unknown[]) {
    const out = (original as (...a: unknown[]) => unknown).apply(this, args);
    if (out instanceof Promise) {
      return out.then((res: { fields?: { name: string }[]; rows?: Record<string, unknown>[] }) => {
        if (res?.fields?.some((f) => f.name === "tools_snapshot")) {
          for (const r of res.rows ?? []) sent.push(r.tools_snapshot);
        }
        return res;
      });
    }
    return out;
  };
  pg.Client.prototype.query = patched as typeof original;
  try {
    await fn();
  } finally {
    pg.Client.prototype.query = original;
  }
  return sent;
}

describe("team connector rows (KOBE-1153)", () => {
  it("sends and parses a snapshot once, again only when it changes", async () => {
    const w = await world();
    const first = await rows(w.team);
    const tools = first.find((r) => r.id === w.connector.id)?.tools;
    expect(tools?.map((t) => t.name)).toEqual(w.connector.tools.map((t) => t.name));

    const again = await sentSnapshots(async () => {
      const second = await rows(w.team);
      expect(second.find((r) => r.id === w.connector.id)?.tools).toBe(tools);
    });
    expect(again).toEqual([null]);

    const [kept] = w.connector.tools;
    await fx.admin.query(`UPDATE connectors SET tools_snapshot = $2::jsonb WHERE id = $1`, [
      w.connector.id,
      JSON.stringify([kept]),
    ]);
    const changed = await sentSnapshots(async () => {
      const third = await rows(w.team);
      expect(third.find((r) => r.id === w.connector.id)?.tools.map((t) => t.name)).toEqual([
        kept?.name,
      ]);
    });
    expect(changed).toHaveLength(1);
    expect(changed[0]).not.toBeNull();
  });

  it("serves the same parse to another team with the connector, under its own exposure", async () => {
    const a = await world();
    const b = await world();
    await enableConnector(fx.admin, b.team, a.connector.id, b.owner.id, "read_only", []);
    const ta = (await rows(a.team)).find((r) => r.id === a.connector.id);
    const tb = (await rows(b.team)).find((r) => r.id === a.connector.id);
    expect(tb?.tools).toBe(ta?.tools);
    expect(ta?.exposure).toBe("all");
    expect(tb?.exposure).toBe("read_only");
  });
});
