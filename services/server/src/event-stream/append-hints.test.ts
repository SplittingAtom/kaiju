import { beforeEach, describe, expect, it, vi } from "vitest";
import { CommitOutcomeUnknownError, type KaijuDb, type KaijuTx } from "@kaiju/db";
import type * as Db from "@kaiju/db";

// withTeam stands in for a transaction whose COMMIT the test decides (KOBE-979 review).
const commit = vi.hoisted(() => ({ outcome: "ok" as "ok" | "unknown" | "rollback" }));
vi.mock("@kaiju/db", async (importOriginal) => {
  const actual = await importOriginal<typeof Db>();
  return {
    ...actual,
    withTeam: async (_db: unknown, _team: string, fn: (tx: unknown) => Promise<unknown>) => {
      const out = await fn(fakeTx());
      if (commit.outcome === "unknown")
        throw new actual.CommitOutcomeUnknownError(new Error("cut"));
      if (commit.outcome === "rollback") throw new Error("rolled back");
      return out;
    },
  };
});

const { appendRunEventsInTx, deferRunHints, withAppendTx } = await import("./append.js");

const TEAM = "00000000-0000-4000-8000-0000000000aa";
const RUN = "00000000-0000-4000-8000-0000000000bb";

/** Enough of a transaction for one append: lock and tail reads, insert returning seq 1..n. */
function fakeTx(): KaijuTx {
  return {
    execute: vi.fn(async () => ({ rows: [{ id: RUN }] })),
    insert: () => ({
      values: (rows: readonly { type: string; payload: unknown }[]) => ({
        returning: async () =>
          rows.map((r, i) => ({
            seq: i + 1,
            type: r.type,
            payload: r.payload,
            createdAt: new Date(),
          })),
      }),
    }),
  } as unknown as KaijuTx;
}

function fakeDb() {
  const execute = vi.fn(async () => ({ rows: [] }));
  return { db: { execute } as unknown as KaijuDb, execute };
}

const delta = { type: "text.delta", payload: { message_id: "m", content_index: 0, delta: "x" } };

describe("withAppendTx hints after commit (KOBE-979)", () => {
  beforeEach(() => {
    commit.outcome = "ok";
  });

  it("hands the newest seq to the sink after a commit", async () => {
    const { db, execute } = fakeDb();
    const hint = vi.fn(() => true);
    const restore = deferRunHints(db, { hint });
    await withAppendTx(db, TEAM, (tx) => appendRunEventsInTx(tx, TEAM, RUN, [delta, delta]));
    restore();
    expect(hint).toHaveBeenCalledWith(RUN, 2);
    expect(execute).not.toHaveBeenCalled();
  });

  it("still hints when the commit's outcome is unknown, and rethrows", async () => {
    const { db } = fakeDb();
    const hint = vi.fn(() => true);
    const restore = deferRunHints(db, { hint });
    commit.outcome = "unknown";
    await expect(
      withAppendTx(db, TEAM, (tx) => appendRunEventsInTx(tx, TEAM, RUN, [delta])),
    ).rejects.toBeInstanceOf(CommitOutcomeUnknownError);
    restore();
    expect(hint).toHaveBeenCalledWith(RUN, 1);
  });

  it("sends nothing for a rollback", async () => {
    const { db, execute } = fakeDb();
    const hint = vi.fn(() => true);
    const restore = deferRunHints(db, { hint });
    commit.outcome = "rollback";
    await expect(
      withAppendTx(db, TEAM, (tx) => appendRunEventsInTx(tx, TEAM, RUN, [delta])),
    ).rejects.toThrow("rolled back");
    restore();
    expect(hint).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it("sends the hint itself when the sink was removed while the transaction ran (shutdown race)", async () => {
    const { db, execute } = fakeDb();
    const hint = vi.fn(() => true);
    const restore = deferRunHints(db, { hint });
    await withAppendTx(db, TEAM, async (tx) => {
      await appendRunEventsInTx(tx, TEAM, RUN, [delta]);
      restore(); // createServerDeps.close() undefers before the commit
    });
    expect(hint).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
  });

  it("sends the hint itself when the sink refuses it (notifier closed)", async () => {
    const { db, execute } = fakeDb();
    const restore = deferRunHints(db, { hint: () => false });
    await withAppendTx(db, TEAM, (tx) => appendRunEventsInTx(tx, TEAM, RUN, [delta]));
    restore();
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
  });
});
