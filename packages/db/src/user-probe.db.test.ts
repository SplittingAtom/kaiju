import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDb, type KaijuDatabase } from "./client.js";
import { quoteIdent } from "./roles.js";
import {
  connectors,
  memberConnectorCredentials,
  siteRoles,
  teamMembers,
  teams,
  users,
} from "./schema/index.js";
import { USER_TABLES } from "./tenancy.js";
import { USER_PROBE_FIXTURES } from "./testing/user-probe-fixtures.js";
import { withTeam } from "./with-team.js";
import { withUser } from "./with-user.js";

/**
 * Cross-user probe suite (KOBE-934 ac-3). User tables hold one member's own secrets (their Site
 * connector credentials): seeds two members, A and B, where B is also a Workspace admin of a team
 * A belongs to and a Site admin, then queries every user table as the app role with raw SQL and
 * no app-level filters. Anything but the member's own rows, in any other scope, is leakage.
 */
const userA = randomUUID();
const userB = randomUUID();
const team = randomUUID();
let owner: KaijuDatabase;
let app: KaijuDatabase;
let single: KaijuDatabase;

beforeAll(async () => {
  owner = createDb(inject("ownerUrl"));
  await owner.db.insert(users).values([
    { id: userA, name: "Member A", email: `${userA}@probe.test` },
    { id: userB, name: "Admin B", email: `${userB}@probe.test` },
  ]);
  await owner.db.insert(teams).values({ id: team, slug: `u-${team.slice(0, 8)}`, name: "Team" });
  await withTeam(owner.db, team, (tx) =>
    tx.insert(teamMembers).values([
      { teamId: team, userId: userA, role: "member" },
      { teamId: team, userId: userB, role: "team_admin" },
    ]),
  );
  await owner.db.insert(siteRoles).values({ userId: userB, role: "admin" });

  app = createDb(inject("appUrl"));
  single = createDb(inject("appUrl"), { max: 1 });
  for (const table of USER_TABLES) {
    for (const userId of [userA, userB]) {
      await withUser(app.db, userId, (tx) => USER_PROBE_FIXTURES[table](tx, userId));
    }
  }
});

afterAll(async () => {
  await app?.close();
  await single?.close();
  await owner?.close();
});

async function expectRlsViolation(promise: Promise<unknown>): Promise<void> {
  const err: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  const cause = (err as { cause?: { code?: string; message?: string } } | undefined)?.cause;
  expect(cause?.code, String(err)).toBe("42501");
  expect(cause?.message).toMatch(/row-level security/);
}

const userIdsIn = (table: string, userId: string): Promise<string[]> =>
  withUser(app.db, userId, async (tx) => {
    const result = await tx.execute<{ user_id: string }>(
      sql.raw(`SELECT user_id FROM ${quoteIdent(table)}`),
    );
    return result.rows.map((r) => r.user_id);
  });

describe.each(USER_TABLES)("cross-user probe: %s", (table) => {
  const t = quoteIdent(table);

  it("returns zero rows outside withUser", async () => {
    const result = await app.pool.query(`SELECT count(*)::int AS n FROM ${t}`);
    expect(result.rows[0]).toEqual({ n: 0 });
  });

  it("returns only the member's own rows inside withUser", async () => {
    const a = await userIdsIn(table, userA);
    const b = await userIdsIn(table, userB);
    expect(a.length).toBeGreaterThan(0);
    expect(new Set(a)).toEqual(new Set([userA]));
    expect(new Set(b)).toEqual(new Set([userB]));
  });

  it("shows nothing in a team transaction, even the team of both members (a Workspace admin)", async () => {
    const n = await withTeam(app.db, team, async (tx) => {
      const result = await tx.execute<{ n: number }>(
        sql.raw(`SELECT count(*)::int AS n FROM ${t}`),
      );
      return result.rows[0]?.n;
    });
    expect(n).toBe(0);
  });

  it("shows nothing under break-glass settings (a Site admin with a grant)", async () => {
    const client = await app.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `SELECT set_config('kobe.break_glass_grant', $1, true), set_config('kobe.break_glass_actor', $2, true)`,
        [randomUUID(), userB],
      );
      const result = await client.query(`SELECT count(*)::int AS n FROM ${t}`);
      expect(result.rows[0]).toEqual({ n: 0 });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("cannot update or delete another member's rows", async () => {
    await withUser(app.db, userB, async (tx) => {
      const updated = await tx.execute(
        sql.raw(`UPDATE ${t} SET user_id = user_id WHERE user_id = '${userA}'`),
      );
      const deleted = await tx.execute(sql.raw(`DELETE FROM ${t} WHERE user_id = '${userA}'`));
      expect(updated.rowCount).toBe(0);
      expect(deleted.rowCount).toBe(0);
    });
    expect((await userIdsIn(table, userA)).length).toBeGreaterThan(0);
  });

  it("cannot hand its own row to another member", async () => {
    await expectRlsViolation(
      withUser(app.db, userA, (tx) =>
        tx.execute(sql.raw(`UPDATE ${t} SET user_id = '${userB}' WHERE user_id = '${userA}'`)),
      ),
    );
  });

  it("cannot insert a row for another member", async () => {
    await expectRlsViolation(
      withUser(app.db, userA, (tx) => USER_PROBE_FIXTURES[table](tx, userB)),
    );
  });

  it("cannot insert outside withUser", async () => {
    await expectRlsViolation(
      app.db.transaction((tx) => USER_PROBE_FIXTURES[table](tx, userA)),
    );
  });
});

describe("withUser (Postgres, KOBE-934)", () => {
  it("sets kaiju.user_id for the transaction only, on a reused connection too", async () => {
    const inside = await withUser(single.db, userA, async (tx) => {
      const r = await tx.execute<{ v: string }>(sql`SELECT current_setting('kaiju.user_id') AS v`);
      return r.rows[0]?.v;
    });
    expect(inside).toBe(userA);
    const after = await single.pool.query<{ v: string | null }>(
      `SELECT NULLIF(current_setting('kaiju.user_id', true), '') AS v`,
    );
    expect(after.rows[0]?.v).toBeNull();
    const n = await single.pool.query(`SELECT count(*)::int AS n FROM member_connector_credentials`);
    expect(n.rows[0]).toEqual({ n: 0 });
  });

  it("refuses inside withTeam, nested, and withTeam refuses inside it", async () => {
    await withTeam(app.db, team, async (tx) => {
      await expect(withUser(tx, userA, async () => 1)).rejects.toThrow(/inside withTeam/);
    });
    await withUser(app.db, userA, async (tx) => {
      await expect(withUser(tx, userB, async () => 1)).rejects.toThrow(/nested/);
      await expect(withTeam(tx, team, async () => 1)).rejects.toThrow(/user scope/);
      const r = await tx.execute<{ v: string }>(sql`SELECT current_setting('kaiju.user_id') AS v`);
      expect(r.rows[0]?.v).toBe(userA);
    });
  });

  it("deletes a member's credentials with the account and with the connector (cascades)", async () => {
    const gone = randomUUID();
    await owner.db.insert(users).values({ id: gone, name: "Gone", email: `${gone}@probe.test` });
    await withUser(app.db, gone, (tx) =>
      USER_PROBE_FIXTURES.member_connector_credentials(tx, gone),
    );
    const [row] = await withUser(app.db, gone, (tx) =>
      tx
        .select({ connectorId: memberConnectorCredentials.connectorId })
        .from(memberConnectorCredentials),
    );
    expect(row).toBeDefined();
    await owner.db.delete(users).where(eq(users.id, gone));
    expect(await userIdsIn("member_connector_credentials", gone)).toEqual([]);

    await withUser(app.db, userA, (tx) =>
      USER_PROBE_FIXTURES.member_connector_credentials(tx, userA),
    );
    const before = await userIdsIn("member_connector_credentials", userA);
    const connectorIds = await withUser(app.db, userA, (tx) =>
      tx
        .select({ id: memberConnectorCredentials.connectorId })
        .from(memberConnectorCredentials),
    );
    const last = connectorIds.at(-1)?.id ?? "";
    await owner.db.delete(connectors).where(eq(connectors.id, last));
    expect((await userIdsIn("member_connector_credentials", userA)).length).toBe(
      before.length - 1,
    );
  });
});
