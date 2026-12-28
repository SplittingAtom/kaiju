import pg from "pg";
import { withTeam, type KaijuTx } from "@kaiju/db";
import { describe, expect, it } from "vitest";
import { fx, useMcpWorld, world } from "../mcp/mcp.test-helpers.js";
import { enableConnector } from "../testing/mcp-fixtures.js";
import { createParsedSnapshots, type ParsedSnapshots } from "../connectors/parsed-snapshots.js";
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

  /** Runs the read with `cache`, calling `during` once its first statement has answered. */
  const readWith = (team: string, cache: ParsedSnapshots, during: () => Promise<void>) =>
    withTeam(fx.db, team, (tx) => {
      let fired = false;
      const racing = new Proxy(tx, {
        get(target, prop, receiver) {
          if (prop !== "execute") return Reflect.get(target, prop, receiver) as unknown;
          return async (...args: Parameters<KaijuTx["execute"]>) => {
            const out = await target.execute(...args);
            if (!fired) {
              fired = true;
              await during();
            }
            return out;
          };
        },
      });
      return loadTeamConnectorRows(racing, team, cache);
    });

  it("keeps the tools when the cache entry is evicted while the query runs", async () => {
    const w = await world();
    const cache = createParsedSnapshots(1);
    const names = w.connector.tools.map((t) => t.name);
    await withTeam(fx.db, w.team, (tx) => loadTeamConnectorRows(tx, w.team, cache));
    const got = await readWith(w.team, cache, async () => {
      cache.parse("someone-else", "h", []); // evicts this connector's entry (bound 1)
    });
    expect(got.find((r) => r.id === w.connector.id)?.tools.map((t) => t.name)).toEqual(names);
    const after = await withTeam(fx.db, w.team, (tx) => loadTeamConnectorRows(tx, w.team, cache));
    expect(after.find((r) => r.id === w.connector.id)?.tools.map((t) => t.name)).toEqual(names);
  });

  it("keeps the tools when another read stores a newer hash meanwhile", async () => {
    const w = await world();
    const cache = createParsedSnapshots(8);
    const names = w.connector.tools.map((t) => t.name);
    await withTeam(fx.db, w.team, (tx) => loadTeamConnectorRows(tx, w.team, cache));
    const got = await readWith(w.team, cache, async () => {
      cache.parse(w.connector.id, "f".repeat(64), [w.connector.tools[0]]);
    });
    expect(got.find((r) => r.id === w.connector.id)?.tools.map((t) => t.name)).toEqual(names);
    // The newer entry another read stored is left alone.
    expect(cache.has(w.connector.id, "f".repeat(64))).toBe(true);
  });

  it("reads the snapshot again when a row comes back without one it holds no parse for", async () => {
    const w = await world();
    const names = w.connector.tools.map((t) => t.name);
    const real = createParsedSnapshots(8);
    await withTeam(fx.db, w.team, (tx) => loadTeamConnectorRows(tx, w.team, real));
    // A cache that names the hash but has lost the parse by the time the rows are read.
    const forgetful: ParsedSnapshots = {
      ...real,
      pinned: () => {
        const view = real.pinned();
        let asked = 0;
        return {
          entries: () => view.entries(),
          get: (id: string) => (asked++ === 0 ? undefined : view.get(id)),
        } as unknown as ReturnType<ParsedSnapshots["pinned"]>;
      },
    };
    const got = await withTeam(fx.db, w.team, (tx) =>
      loadTeamConnectorRows(tx, w.team, forgetful),
    );
    expect(got.find((r) => r.id === w.connector.id)?.tools.map((t) => t.name)).toEqual(names);
  });
});
