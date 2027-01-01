import { randomUUID } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDb, type KaijuDb, type KaijuTx } from "./client.js";
import { withTeam } from "./with-team.js";
import { withUser } from "./with-user.js";
import { isReadStatement } from "./write-tracking.js";

/** withUser() checks and sets its scope in one statement (KOBE-1177), as withTeam() does. */
const app = createDb(inject("appUrl"), { max: 1 });
afterAll(() => app.close());

interface Scope extends Record<string, unknown> {
  team: string | null;
  member: string | null;
}
const scopeOf = async (tx: KaijuTx): Promise<Scope | undefined> =>
  (
    await tx.execute<Scope>(sql`
      SELECT NULLIF(current_setting('kobe.team_id', true), '') AS team,
             NULLIF(current_setting('kaiju.user_id', true), '') AS member`)
  ).rows[0];

/** `tx` as a db whose `transaction()` opens no savepoint: nothing undoes what a refused call set. */
const withoutSavepoint = (tx: KaijuTx): KaijuDb =>
  ({ transaction: (fn: (t: KaijuTx) => Promise<unknown>) => fn(tx) }) as unknown as KaijuDb;

/** Records each statement sent through `tx`, with its parameters. */
function recording(tx: KaijuTx) {
  const sent: { sql: string; params: unknown[] }[] = [];
  const dialect = new PgDialect();
  const execute = ((query: SQL) => {
    sent.push(dialect.sqlToQuery(query));
    return tx.execute(query);
  }) as KaijuTx["execute"];
  const recorded = new Proxy(tx, {
    get: (target, key) => (key === "execute" ? execute : (Reflect.get(target, key) as unknown)),
  });
  return { db: withoutSavepoint(recorded), sent };
}

describe("withUser checks and sets the scope in one statement (KOBE-1177)", () => {
  it("sends one statement before the callback, a read for retry purposes, and sets the user", async () => {
    await app.db.transaction(async (tx) => {
      const { db, sent } = recording(tx);
      const member = randomUUID();
      let before = 0;
      const seen = await withUser(db, member, () => {
        before = sent.length;
        return scopeOf(tx);
      });
      expect(before).toBe(1);
      expect(sent[0]?.sql).toMatch(/AS MATERIALIZED/);
      expect(sent[0]?.sql).toMatch(/set_config/);
      expect(sent[0]?.sql).not.toContain(member);
      expect(sent[0]?.params).toContain(member);
      // Not a write: a read-only withUser() whose COMMIT is cut stays retryable (KOBE-967).
      expect(isReadStatement(sent[0]?.sql ?? "")).toBe(true);
      expect(seen).toEqual({ team: null, member });
    });
  });

  it("a refused call sets nothing, not even until a savepoint is undone", async () => {
    let ran = 0;
    const callback = async () => ++ran;
    const [team, member] = [randomUUID(), randomUUID()];
    await withTeam(app.db, team, async (tx) => {
      await expect(withUser(withoutSavepoint(tx), randomUUID(), callback)).rejects.toThrow(
        "withUser: not allowed inside withTeam",
      );
      expect(await scopeOf(tx)).toEqual({ team, member: null });
    });
    await withUser(app.db, member, async (tx) => {
      for (const id of [randomUUID(), member]) {
        await expect(withUser(withoutSavepoint(tx), id, callback)).rejects.toThrow(
          "withUser: nested withUser is not allowed",
        );
      }
      expect(await scopeOf(tx)).toEqual({ team: null, member });
    });
    expect(ran).toBe(0);
  });

  it("leaves no user on the pooled connection, and accepts a setting reset to ''", async () => {
    for (let i = 0; i < 2; i++) {
      const member = randomUUID();
      expect(await withUser(app.db, member, scopeOf)).toEqual({ team: null, member });
      const after = await app.pool.query<{ v: string | null }>(
        `SELECT NULLIF(current_setting('kaiju.user_id', true), '') AS v`,
      );
      expect(after.rows[0]?.v).toBeNull();
    }
  });
});

type Enter = (db: KaijuDb, id: string, fn: (tx: KaijuTx) => Promise<unknown>) => Promise<unknown>;

describe("two scopes started at once on one transaction (KOBE-1177)", () => {
  const cases: [string, Enter, Enter][] = [
    ["withUser, withTeam", withUser, withTeam],
    ["withTeam, withUser", withTeam, withUser],
    ["withTeam, withTeam", withTeam, withTeam],
    ["withUser, withUser", withUser, withUser],
  ];
  it.each(cases)("%s: one wins, the other is refused and never runs", async (_name, a, b) => {
    await app.db.transaction(async (tx) => {
      const db = withoutSavepoint(tx);
      const ids = [randomUUID(), randomUUID()] as const;
      const seen: (Scope | undefined)[] = [];
      const callback = async () => {
        // Twice, so a scope the other call set later would show.
        seen.push(await scopeOf(tx), await scopeOf(tx));
      };
      const [first, second] = await Promise.allSettled([
        a(db, ids[0], callback),
        b(db, ids[1], callback),
      ]);
      expect(first.status).toBe("fulfilled");
      expect(second.status).toBe("rejected");
      expect(String((second as PromiseRejectedResult).reason)).toMatch(/not allowed|nested/);
      const winner =
        a === withTeam ? { team: ids[0], member: null } : { team: null, member: ids[0] };
      expect(seen).toEqual([winner, winner]);
    });
  });

  it.each(cases)("%s: with their savepoints, never both in force", async (_name, a, b) => {
    await app.db.transaction(async (tx) => {
      const ids = [randomUUID(), randomUUID()] as const;
      const seen: (Scope | undefined)[] = [];
      const callback = async (inner: KaijuTx) => {
        for (let i = 0; i < 4; i++) seen.push(await scopeOf(inner));
      };
      const results = await Promise.allSettled([a(tx, ids[0], callback), b(tx, ids[1], callback)]);
      expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
      for (const s of seen) {
        expect([s?.team, s?.member]).not.toContain(ids[1]);
        expect(s?.team && s.member).toBeFalsy();
      }
    });
  });
});
