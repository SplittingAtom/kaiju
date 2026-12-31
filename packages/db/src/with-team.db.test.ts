import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { createDb, type KaijuDatabase, type KaijuDb, type KaijuTx } from "./client.js";
import { teamMembers, teams, users } from "./schema/index.js";
import { withTeam } from "./with-team.js";
import { withUser } from "./with-user.js";
import { isReadStatement } from "./write-tracking.js";

const app = createDb(inject("appUrl"), { max: 1 });
afterAll(() => app.close());

describe("withTeam (Postgres)", () => {
  it("sets kobe.team_id for the transaction only", async () => {
    const teamId = randomUUID();
    const inside = await withTeam(app.db, teamId, async (tx) => {
      const r = await tx.execute<{ v: string }>(sql`SELECT current_setting('kobe.team_id') AS v`);
      return r.rows[0]?.v;
    });
    expect(inside).toBe(teamId);

    const after = await app.pool.query<{ v: string | null }>(
      `SELECT NULLIF(current_setting('kobe.team_id', true), '') AS v`,
    );
    expect(after.rows[0]?.v).toBeNull();
  });

  it("refuses to nest withTeam inside another team's transaction", async () => {
    const outer = randomUUID();
    const inner = randomUUID();
    const seen = await withTeam(app.db, outer, async (tx) => {
      await expect(withTeam(tx, inner, async () => "switched")).rejects.toThrow(/nested/i);
      const r = await tx.execute<{ v: string }>(sql`SELECT current_setting('kobe.team_id') AS v`);
      return r.rows[0]?.v;
    });
    expect(seen).toBe(outer);
  });

  it("rolls back everything when the callback throws", async () => {
    const owner = createDb(inject("ownerUrl"));
    const teamId = randomUUID();
    await owner.db
      .insert(teams)
      .values({ id: teamId, slug: `r-${teamId.slice(0, 8)}`, name: "Rollback" });
    await owner.close();

    await expect(
      withTeam(app.db, teamId, async (tx) => {
        const userId = randomUUID();
        await tx.insert(users).values({ id: userId, name: "R", email: `${userId}@probe.test` });
        await tx.insert(teamMembers).values({ teamId, userId, role: "member" });
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    const remaining = await withTeam(app.db, teamId, (tx) => tx.select().from(teamMembers));
    expect(remaining).toEqual([]);
  });
});

interface Scope extends Record<string, unknown> {
  team: string | null;
  member: string | null;
}
/** The settings as they are: NULL (never set on this session) and '' (set before) kept apart. */
const RAW_SCOPE = `SELECT current_setting('kobe.team_id', true) AS team,
                          current_setting('kaiju.user_id', true) AS member`;
const rawScope = async (tx: KaijuTx): Promise<Scope | undefined> =>
  (await tx.execute<Scope>(sql.raw(RAW_SCOPE))).rows[0];

/** Runs `fn` with a one-connection pool of its own, so its first use is on a fresh session. */
async function onFreshConnection(fn: (d: KaijuDatabase) => Promise<void>): Promise<void> {
  const d = createDb(inject("appUrl"), { max: 1 });
  try {
    await fn(d);
  } finally {
    await d.close();
  }
}

/** Every statement a pg client sends while `fn` runs, with its parameters. */
async function sentWhile(
  fn: () => Promise<unknown>,
): Promise<{ text: string; values: unknown[] }[]> {
  const sent: { text: string; values: unknown[] }[] = [];
  const original = pg.Client.prototype.query;
  pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
    const [first, second] = args as [string | { text: string }, unknown];
    sent.push({
      text: typeof first === "string" ? first : first.text,
      values: Array.isArray(second) ? second : [],
    });
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof original;
  try {
    await fn();
  } finally {
    pg.Client.prototype.query = original;
  }
  return sent;
}

/**
 * `tx` as a db whose `transaction()` opens no savepoint, so nothing undoes what a refused
 * withTeam() did: a team it had set, even for a moment, would still be in force afterwards.
 */
const withoutSavepoint = (tx: KaijuTx): KaijuDb =>
  ({ transaction: (fn: (t: KaijuTx) => Promise<unknown>) => fn(tx) }) as unknown as KaijuDb;

describe("withTeam checks and sets the scope in one statement (KOBE-1090)", () => {
  it("sends one statement between BEGIN and the callback, the id bound", async () => {
    await app.pool.query("SELECT 1"); // the session's own SETs are not counted
    const team = randomUUID();
    const sent = await sentWhile(() =>
      withTeam(app.db, team, (tx) => tx.execute(sql`SELECT 'callback'`)),
    );
    expect(sent.map((s) => s.text.trim().split(/\s+/)[0]?.toLowerCase())).toEqual([
      "begin",
      "with",
      "select",
      "commit",
    ]);
    const scope = sent[1];
    expect(scope?.text).not.toContain(team);
    expect(scope?.values).toContain(team);
    // Not a write: a read-only withTeam() whose COMMIT is cut stays retryable (KOBE-967).
    expect(isReadStatement(scope?.text ?? "")).toBe(true);
  });

  it("reads the settings into a materialized row before anything can set the team", async () => {
    const sent = await sentWhile(() => withTeam(app.db, randomUUID(), async () => 1));
    const scope = sent.find((s) => /set_config/.test(s.text));
    const plan = await app.pool.query<{ "QUERY PLAN": string }>(
      `EXPLAIN (VERBOSE, COSTS OFF) ${scope?.text}`,
      scope?.values,
    );
    const lines = plan.rows.map((r) => r["QUERY PLAN"]);
    // The outer node reads the CTE's stored row: its output names the columns, never the settings.
    expect(lines[0]).toMatch(/^CTE Scan on scope/);
    expect(lines[1]).toMatch(
      /^\s+Output: scope\.team, scope\.member, CASE WHEN \(\(scope\.team IS NULL\) AND \(scope\.member IS NULL\)\) THEN set_config\(/,
    );
    expect(lines[1]).not.toMatch(/current_setting/);
    expect(lines[2]).toMatch(/^\s+CTE scope/);
    expect(lines.slice(3).join("\n")).toMatch(/current_setting/);
    expect(lines.slice(3).join("\n")).not.toMatch(/set_config/);
  });

  it("a refused call never sets the team, not even until the savepoint is undone", async () => {
    const outer = randomUUID();
    let ran = 0;
    const callback = async () => ++ran;
    await withTeam(app.db, outer, async (tx) => {
      const bare = withoutSavepoint(tx);
      await expect(withTeam(bare, randomUUID(), callback)).rejects.toThrow(
        "withTeam: nested withTeam is not allowed",
      );
      expect((await rawScope(tx))?.team).toBe(outer);
      // The same team again is nested too.
      await expect(withTeam(bare, outer, callback)).rejects.toThrow(
        "withTeam: nested withTeam is not allowed",
      );
      expect((await rawScope(tx))?.team).toBe(outer);
    });
    await onFreshConnection(async (d) => {
      const member = randomUUID();
      await withUser(d.db, member, async (tx) => {
        await expect(withTeam(withoutSavepoint(tx), randomUUID(), callback)).rejects.toThrow(
          "withTeam: not allowed while a user scope is set",
        );
        expect(await rawScope(tx)).toEqual({ team: null, member });
      });
    });
    expect(ran).toBe(0);
  });

  it("the refusal sends nothing but the check and its savepoint", async () => {
    await withTeam(app.db, randomUUID(), async (tx) => {
      const sent = await sentWhile(() =>
        withTeam(tx, randomUUID(), (inner) => inner.execute(sql`SELECT 'callback'`)).catch(
          () => undefined,
        ),
      );
      expect(sent.map((s) => s.text.trim().split(/\s+/)[0]?.toLowerCase())).toEqual([
        "savepoint",
        "with",
        "rollback",
      ]);
    });
  });

  it("with both scopes in force, the team's refusal comes first", async () => {
    await app.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('kobe.team_id', ${randomUUID()}, true),
                   set_config('kaiju.user_id', ${randomUUID()}, true)`,
      );
      await expect(withTeam(tx, randomUUID(), async () => 1)).rejects.toThrow(/nested withTeam/);
    });
  });

  it("treats a setting never set (NULL) and one reset to '' alike: no scope", async () => {
    await onFreshConnection(async (d) => {
      const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
      const before = (await d.pool.query<Scope>(RAW_SCOPE)).rows[0];
      expect(before).toEqual({ team: null, member: null });
      expect((await withTeam(d.db, first, rawScope))?.team).toBe(first);
      await withUser(d.db, randomUUID(), async () => 1);
      // Postgres leaves '' behind once a custom setting was used on the session.
      expect((await d.pool.query<Scope>(RAW_SCOPE)).rows[0]).toEqual({ team: "", member: "" });
      expect((await withTeam(d.db, second, rawScope))?.team).toBe(second);
      // Set to '' inside the transaction itself, as scanTeams() leaves it.
      await d.db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT set_config('kobe.team_id', '', true), set_config('kaiju.user_id', '', true)`,
        );
        expect((await withTeam(tx, third, rawScope))?.team).toBe(third);
      });
    });
  });

  it("refuses a scope left on the session itself, and leaves it as it was", async () => {
    await onFreshConnection(async (d) => {
      const left = randomUUID();
      await d.pool.query(`SELECT set_config('kobe.team_id', $1, false)`, [left]);
      await expect(withTeam(d.db, randomUUID(), async () => 1)).rejects.toThrow(/nested withTeam/);
      expect((await d.pool.query<Scope>(RAW_SCOPE)).rows[0]?.team).toBe(left);
      await d.pool.query(`SELECT set_config('kobe.team_id', '', false)`);
      await d.pool.query(`SELECT set_config('kaiju.user_id', $1, false)`, [left]);
      await expect(withTeam(d.db, randomUUID(), async () => 1)).rejects.toThrow(/user scope/);
      expect((await d.pool.query<Scope>(RAW_SCOPE)).rows[0]).toEqual({ team: "", member: left });
    });
  });

  it("leaves no team on a pooled connection after commit, rollback, SQL error or refusal", async () => {
    await onFreshConnection(async (d) => {
      const pid = async () =>
        (await d.pool.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid;
      const session = await pid();
      const clean = async () => {
        expect((await d.pool.query<Scope>(RAW_SCOPE)).rows[0]?.team || null).toBeNull();
        expect(await pid()).toBe(session); // the same session, reused
      };
      const refused = async (tx: KaijuTx) => withTeam(tx, randomUUID(), async () => 1);
      await withTeam(d.db, randomUUID(), async () => 1);
      await clean();
      await expect(
        withTeam(d.db, randomUUID(), () => Promise.reject(new Error("boom"))),
      ).rejects.toThrow("boom");
      await clean();
      await expect(
        withTeam(d.db, randomUUID(), (tx) => tx.execute(sql`SELECT 1 / 0`)),
      ).rejects.toThrow();
      await clean();
      await expect(withTeam(d.db, randomUUID(), refused)).rejects.toThrow(/nested withTeam/);
      await clean();
      await expect(withUser(d.db, randomUUID(), refused)).rejects.toThrow(/user scope/);
      await clean();
      const next = randomUUID();
      expect((await withTeam(d.db, next, rawScope))?.team).toBe(next);
    });
  });

  it("in a caller's transaction: undone with its savepoint, kept when the savepoint is released", async () => {
    await app.db.transaction(async (tx) => {
      const team = randomUUID();
      await expect(
        withTeam(tx, randomUUID(), () => Promise.reject(new Error("boom"))),
      ).rejects.toThrow("boom");
      expect((await rawScope(tx))?.team || null).toBeNull();
      expect((await withTeam(tx, team, rawScope))?.team).toBe(team);
      // RELEASE keeps a transaction-local setting, so a second team here must be refused.
      expect((await rawScope(tx))?.team).toBe(team);
      await expect(withTeam(tx, randomUUID(), async () => 1)).rejects.toThrow(/nested withTeam/);
      expect((await rawScope(tx))?.team).toBe(team);
      // A savepoint of the callback's own does not end the scope.
      await tx.transaction(async (inner) => {
        expect((await rawScope(inner))?.team).toBe(team);
        await expect(withUser(inner, randomUUID(), async () => 1)).rejects.toThrow(
          /inside withTeam/,
        );
      });
    });
  });

  it("keeps teams apart on concurrent connections", async () => {
    const d = createDb(inject("appUrl"), { max: 4 });
    try {
      const ids = Array.from({ length: 40 }, () => randomUUID());
      const seen = await Promise.all(
        ids.map(async (id) => (await withTeam(d.db, id, rawScope))?.team),
      );
      expect(seen).toEqual(ids);
    } finally {
      await d.close();
    }
  });
});
