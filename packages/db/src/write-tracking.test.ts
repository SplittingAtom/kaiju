import { describe, expect, it } from "vitest";
import {
  isReadStatement,
  mayHaveCommitted,
  recordPossibleCommit,
  withDbWriteTracking,
} from "./write-tracking.js";

describe("isReadStatement (KOBE-967)", () => {
  it.each([
    "SELECT 1",
    "SELECT kobe_team_deleting($1)",
    "  select * from runs where id = $1 for no key update",
    "WITH x AS (SELECT 1) SELECT * FROM x",
    "SELECT set_config('kobe.team_id', $1, true)",
    "SHOW max_connections",
    "SET statement_timeout = 1000",
    "begin",
    "BEGIN READ ONLY; SELECT set_config('kobe.team_id', 'x', true)",
    "commit",
    "rollback",
    "savepoint sp1",
    "release savepoint sp1",
  ])("reads: %s", (text) => {
    expect(isReadStatement(text)).toBe(true);
  });

  it.each([
    "INSERT INTO runs VALUES (1)",
    "update runs set x = 1",
    "DELETE FROM runs",
    "WITH d AS (DELETE FROM runs RETURNING id) SELECT count(*) FROM d",
    "SELECT kobe_reserve_budget($1, $2)",
    "SELECT kobe_count_model_spend($1)", // not on the read-only list: may write
    "SELECT kaiju_anything($1)",
    "WITH u AS (UPDATE runs AS r SET x = 1 RETURNING r.id) SELECT * FROM u",
    "WITH u AS (UPDATE ONLY runs SET x = 1 RETURNING id) SELECT * FROM u",
    "WITH u AS (UPDATE public.runs r SET x = 1 RETURNING id) SELECT * FROM u",
    "SELECT pg_notify('kobe_models', 'config')",
    "SELECT nextval('s')",
    "NOTIFY kobe_models",
    "TRUNCATE runs",
    "CALL something()",
    "", // unknown: counted as a write
  ])("may write: %s", (text) => {
    expect(isReadStatement(text)).toBe(false);
  });
});

describe("withDbWriteTracking (KOBE-967)", () => {
  it("is undefined outside a scope and false until a possible commit is recorded", async () => {
    expect(mayHaveCommitted()).toBeUndefined();
    await withDbWriteTracking(async () => {
      expect(mayHaveCommitted()).toBe(false);
      await Promise.resolve();
      recordPossibleCommit();
      expect(mayHaveCommitted()).toBe(true);
    });
    expect(mayHaveCommitted()).toBeUndefined();
  });

  it("keeps concurrent scopes apart", async () => {
    const seen: boolean[] = [];
    // Both scopes are in flight at once: each waits here until the other has arrived.
    let arrived = 0;
    let meet: () => void = () => undefined;
    const both = new Promise<void>((r) => (meet = r));
    const barrier = () => {
      arrived += 1;
      if (arrived === 2) meet();
      return both;
    };
    await Promise.all([
      withDbWriteTracking(async () => {
        recordPossibleCommit();
        await barrier();
        seen.push(mayHaveCommitted() === true);
      }),
      withDbWriteTracking(async () => {
        await barrier();
        seen.push(mayHaveCommitted() === false);
      }),
    ]);
    expect(seen).toEqual([true, true]);
  });
});
