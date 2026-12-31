import { describe, expect, it, vi } from "vitest";
import type { KaijuDb } from "./client.js";
import { withTeam } from "./with-team.js";

describe("withTeam (unit)", () => {
  it("rejects a team id that is not a UUID before touching the database", async () => {
    const transaction = vi.fn();
    const db = { transaction } as unknown as KaijuDb;
    await expect(withTeam(db, "not-a-uuid", async () => 1)).rejects.toThrow(/team id/i);
    await expect(withTeam(db, "", async () => 1)).rejects.toThrow(/team id/i);
    expect(transaction).not.toHaveBeenCalled();
  });

  /** A db whose transaction answers the scope statement with `rows`. */
  const answering = (rows: unknown[]) => {
    const execute = vi.fn(async () => ({ rows }));
    const transaction = (fn: (tx: unknown) => Promise<unknown>) => fn({ execute });
    return { db: { transaction } as unknown as KaijuDb, execute };
  };

  it("fails closed unless Postgres confirms this very team was set (KOBE-1090)", async () => {
    const team = "6f1c1f0e-0f43-4c56-8f0a-0f0f6f0c1a11";
    const other = "6f1c1f0e-0f43-4c56-8f0a-0f0f6f0c1a22";
    const fn = vi.fn(async () => 1);
    for (const rows of [
      [],
      [{ team: null, member: null, entered: null }],
      [{ team: null, member: null, entered: other }],
    ]) {
      await expect(withTeam(answering(rows).db, team, fn)).rejects.toThrow(/was not set/);
    }
    expect(fn).not.toHaveBeenCalled();
    const ok = answering([{ team: null, member: null, entered: team }]);
    await expect(withTeam(ok.db, team, fn)).resolves.toBe(1);
    expect(ok.execute).toHaveBeenCalledTimes(1);
  });
});
