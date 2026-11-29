import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type KaijuDatabase } from "./client.js";
import { pgCodeOf } from "./pg-errors.js";
import { createTestDatabase, testServerUrl, type TestDatabase } from "./test-support/database.js";
import {
  WORKSPACE_DELETION_GRACE_DAYS,
  WorkspaceDeletionRuleError,
  readWorkspaceDeletionRule,
  setWorkspaceDeletionRule,
} from "./workspace-deletion/index.js";

/**
 * KOBE-788 (DW-1, spec delete-workspace §5.1, §5.2, §5.6): the `teams` guard trigger. The states
 * go active → pending_deletion → deleting → deleted only; the approval rule (a Site setting the
 * trigger reads and stores on the request) decides who requests, approves and confirms; the
 * Registry team, the last non-Registry Workspace and a Workspace under an active or requested
 * legal hold cannot enter deletion; `deleting` waits for the grace period, for every hold and for
 * a renewed confirmation after a hold released during the grace period.
 *
 * Its own database: the guard counts the Site's admins and Workspaces and reads every hold, so the
 * teams, roles and holds of other test files would change its answers.
 */
let db: TestDatabase | undefined;
const database = (): TestDatabase => {
  if (!db) throw new Error("database not created");
  return db;
};
let admin: pg.Client;
let app: pg.Client;
let appDb: KaijuDatabase;

let owner = "";
let adminA = "";
let adminB = "";
let plain = "";
/** A Workspace that stays active, so no test's Workspace is the last one. */
let spare = "";

async function user(name: string, role?: "owner" | "admin"): Promise<string> {
  const id = randomUUID();
  await admin.query(`INSERT INTO users (id, name, email) VALUES ($1, $2, $3)`, [
    id,
    name,
    `${id}@dw.test`,
  ]);
  if (role) await admin.query(`INSERT INTO site_roles (user_id, role) VALUES ($1, $2)`, [id, role]);
  return id;
}

async function team(registry = false): Promise<string> {
  const id = randomUUID();
  await app.query(`INSERT INTO teams (id, slug, name, registry) VALUES ($1, $2, 'W', $3)`, [
    id,
    `dw-${id.slice(0, 8)}`,
    registry,
  ]);
  return id;
}

const request = (id: string, by = adminA, reason: string | null = "team wound up") =>
  app.query(`UPDATE teams SET deletion_requested_by = $2, deletion_reason = $3 WHERE id = $1`, [
    id,
    by,
    reason,
  ]);

const approve = (id: string, by = adminB) =>
  app.query(
    `UPDATE teams SET state = 'pending_deletion', deletion_approved_by = $2 WHERE id = $1`,
    [id, by],
  );

const CLEARED = `deletion_requested_by = NULL, deletion_requested_at = NULL,
  deletion_reason = NULL, deletion_rule = NULL, deletion_approved_by = NULL,
  deletion_approved_at = NULL, deletion_self_approved = false, delete_after = NULL,
  deletion_confirmed_by = NULL, deletion_confirmed_at = NULL`;

const withdraw = (id: string) => app.query(`UPDATE teams SET ${CLEARED} WHERE id = $1`, [id]);
const cancel = (id: string) =>
  app.query(`UPDATE teams SET state = 'active', ${CLEARED} WHERE id = $1`, [id]);
const confirm = (id: string, by = adminA) =>
  app.query(`UPDATE teams SET deletion_confirmed_by = $2 WHERE id = $1`, [id, by]);
const start = (id: string) => app.query(`UPDATE teams SET state = 'deleting' WHERE id = $1`, [id]);
const finish = (id: string) =>
  app.query(
    `UPDATE teams SET state = 'deleted', slug = 'deleted-' || left(replace(id::text, '-', ''), 20),
       settings = '{}', deletion_summary = '{"threads": 0}' WHERE id = $1`,
    [id],
  );

/** Ends the grace period now, as time would (superuser, triggers bypassed). */
async function graceOver(id: string): Promise<void> {
  await admin.query(`SET session_replication_role = replica`);
  await admin.query(`UPDATE teams SET delete_after = now() - interval '1 minute' WHERE id = $1`, [
    id,
  ]);
  await admin.query(`SET session_replication_role = origin`);
}

async function pending(id: string): Promise<void> {
  await request(id);
  await approve(id);
}

async function row(id: string) {
  const { rows } = await admin.query(`SELECT * FROM teams WHERE id = $1`, [id]);
  return rows[0];
}

async function errorOf(
  promise: Promise<unknown>,
): Promise<{ code: string | undefined; message: string }> {
  try {
    await promise;
  } catch (err) {
    return { code: pgCodeOf(err), message: (err as Error).message };
  }
  return { code: undefined, message: "no error" };
}
const codeOf = async (promise: Promise<unknown>) => (await errorOf(promise)).code;

async function setRule(rule: "two_admins" | "owner_only"): Promise<void> {
  await admin.query(
    `INSERT INTO site_settings (key, value) VALUES ('workspace_deletion_rule', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [rule],
  );
}

/** Runs `fn` with every site role but `keep`'s removed, then restores them. */
async function asSoleAdmin(keep: string, fn: () => Promise<void>): Promise<void> {
  const { rows } = await admin.query<{ user_id: string; role: string }>(
    `DELETE FROM site_roles WHERE user_id <> $1 RETURNING user_id, role::text`,
    [keep],
  );
  try {
    await fn();
  } finally {
    for (const r of rows) {
      await admin.query(`INSERT INTO site_roles (user_id, role) VALUES ($1, $2)`, [
        r.user_id,
        r.role,
      ]);
    }
  }
}

function idOf(rows: readonly { id: string }[]): string {
  const id = rows[0]?.id;
  if (!id) throw new Error("insert returned no row");
  return id;
}

async function teamHold(teamId: string, userId: string | null = null): Promise<string> {
  const { rows } = await app.query<{ id: string }>(
    `INSERT INTO legal_holds (team_id, user_id, reason, placed_by) VALUES ($1, $2, 'matter', $3)
     RETURNING id`,
    [teamId, userId, adminA],
  );
  return idOf(rows);
}
const placeTeamHold = (id: string) =>
  app.query(`UPDATE legal_holds SET status = 'active', approved_by = $2 WHERE id = $1`, [
    id,
    adminB,
  ]);
async function releaseTeamHold(id: string): Promise<void> {
  await app.query(
    `UPDATE legal_holds SET release_requested_by = $2, release_reason = 'closed' WHERE id = $1`,
    [id, adminA],
  );
  await app.query(`UPDATE legal_holds SET status = 'released', released_by = $2 WHERE id = $1`, [
    id,
    adminB,
  ]);
}
const withdrawTeamHold = (id: string) =>
  app.query(`UPDATE legal_holds SET status = 'withdrawn', closed_by = $2 WHERE id = $1`, [
    id,
    adminA,
  ]);

async function siteHold(): Promise<string> {
  const { rows } = await app.query<{ id: string }>(
    `INSERT INTO site_legal_holds (reason, placed_by) VALUES ('matter', $1) RETURNING id`,
    [adminA],
  );
  return idOf(rows);
}
const withdrawSiteHold = (id: string) =>
  app.query(`UPDATE site_legal_holds SET status = 'withdrawn', closed_by = $2 WHERE id = $1`, [
    id,
    adminA,
  ]);
async function releaseSiteHold(id: string): Promise<void> {
  await app.query(`UPDATE site_legal_holds SET status = 'active', approved_by = $2 WHERE id = $1`, [
    id,
    adminB,
  ]);
  await app.query(
    `UPDATE site_legal_holds SET release_requested_by = $2, release_reason = 'closed' WHERE id = $1`,
    [id, adminA],
  );
  await app.query(
    `UPDATE site_legal_holds SET status = 'released', released_by = $2 WHERE id = $1`,
    [id, adminB],
  );
}

beforeAll(async () => {
  db = await createTestDatabase(testServerUrl());
  admin = new pg.Client({ connectionString: db.adminUrl });
  app = new pg.Client({ connectionString: db.appUrl });
  await admin.connect();
  await app.connect();
  appDb = createDb(db.appUrl, { max: 2 });
  owner = await user("Owner", "owner");
  adminA = await user("Admin A", "admin");
  adminB = await user("Admin B", "admin");
  plain = await user("Plain user");
  spare = await team();
}, 120_000);

afterAll(async () => {
  await app?.end();
  await admin?.end();
  await appDb?.close();
  await db?.drop();
});

describe("teams state (ac-1)", () => {
  it("starts every Workspace active, with no deletion fields", async () => {
    const id = await team();
    expect(await row(id)).toMatchObject({
      state: "active",
      deletion_requested_by: null,
      deletion_rule: null,
      deletion_self_approved: false,
      delete_after: null,
      deleted_at: null,
      deletion_progress: null,
      deletion_summary: null,
    });
  });

  it("refuses a new Workspace in another state or with a deletion request", async () => {
    const id = randomUUID();
    for (const extra of [
      `state = 'deleting'`,
      `deletion_requested_by = '${adminA}'`,
      `delete_after = now()`,
    ]) {
      const [col, val] = extra.split(" = ");
      expect(
        await codeOf(
          app.query(`INSERT INTO teams (id, slug, name, ${col}) VALUES ($1, $2, 'W', ${val})`, [
            id,
            `dw-${id.slice(0, 8)}`,
          ]),
        ),
        extra,
      ).toBe("55000");
    }
  });

  it("walks active → pending_deletion → deleting → deleted, stamping each step itself", async () => {
    const id = await team();
    await app.query(
      `UPDATE teams SET deletion_requested_by = $2, deletion_reason = 'wound up',
         deletion_requested_at = '2000-01-01', deletion_rule = 'owner_only' WHERE id = $1`,
      [id, adminA],
    );
    const requested = await row(id);
    expect(requested).toMatchObject({ state: "active", deletion_rule: "two_admins" });
    expect(requested.deletion_requested_at.getFullYear()).toBeGreaterThan(2000);

    await app.query(
      `UPDATE teams SET state = 'pending_deletion', deletion_approved_by = $2,
         delete_after = now() WHERE id = $1`,
      [id, adminB],
    );
    const approved = await row(id);
    expect(approved).toMatchObject({
      state: "pending_deletion",
      deletion_approved_by: adminB,
      deletion_self_approved: false,
    });
    const graceMs = approved.delete_after.getTime() - approved.deletion_approved_at.getTime();
    expect(graceMs).toBe(WORKSPACE_DELETION_GRACE_DAYS * 24 * 3600 * 1000);

    await graceOver(id);
    await start(id);
    expect(await row(id)).toMatchObject({ state: "deleting" });
    expect((await row(id)).deletion_started_at).toBeInstanceOf(Date);
    await app.query(
      `UPDATE teams SET deletion_progress = '{"step": "threads", "cursor": "x"}' WHERE id = $1`,
      [id],
    );
    await finish(id);
    const done = await row(id);
    expect(done).toMatchObject({
      state: "deleted",
      slug: `deleted-${id.replaceAll("-", "").slice(0, 20)}`,
      settings: {},
      deletion_summary: { threads: 0 },
    });
    expect(done.deleted_at).toBeInstanceOf(Date);
  });

  it("refuses every other transition", async () => {
    const id = await team();
    expect(await codeOf(start(id))).toBe("55000");
    expect(await codeOf(app.query(`UPDATE teams SET state = 'deleted' WHERE id = $1`, [id]))).toBe(
      "55000",
    );
    // Approval needs a request first.
    expect(await codeOf(approve(id))).toBe("55000");
    await pending(id);
    expect(await codeOf(app.query(`UPDATE teams SET state = 'deleted' WHERE id = $1`, [id]))).toBe(
      "55000",
    );
    await graceOver(id);
    await start(id);
    for (const state of ["active", "pending_deletion"]) {
      expect(
        await codeOf(app.query(`UPDATE teams SET state = $2 WHERE id = $1`, [id, state])),
        state,
      ).toBe("55000");
    }
  });

  it("makes deleted final and the id fixed for ever", async () => {
    const id = await team();
    expect(
      await codeOf(app.query(`UPDATE teams SET id = gen_random_uuid() WHERE id = $1`, [id])),
    ).toBe("55000");
    await pending(id);
    await graceOver(id);
    await start(id);
    await finish(id);
    for (const change of [
      `name = 'again'`,
      `settings = '{"a": 1}'`,
      `deletion_summary = NULL`,
      `state = 'active'`,
      `id = gen_random_uuid()`,
    ]) {
      expect(
        await codeOf(app.query(`UPDATE teams SET ${change} WHERE id = $1`, [id])),
        change,
      ).toBe("55000");
    }
  });

  it("keeps the request, the approval and the slug fixed while the deletion runs", async () => {
    const id = await team();
    await pending(id);
    for (const change of [
      `deletion_reason = 'other'`,
      `deletion_approved_by = '${adminA}'`,
      `delete_after = now()`,
      `deletion_self_approved = true`,
      `deletion_rule = 'owner_only'`,
      `slug = 'dw-moved-${id.slice(0, 6)}'`,
      `deletion_started_at = now()`,
    ]) {
      expect(
        await codeOf(app.query(`UPDATE teams SET ${change} WHERE id = $1`, [id])),
        change,
      ).toBe("55000");
    }
    // A rename stays allowed (the app role keeps UPDATE on teams).
    await app.query(`UPDATE teams SET name = 'Renamed' WHERE id = $1`, [id]);
    await cancel(id);
  });

  it("lets a requester withdraw (or another admin deny) and any change back to active cancel", async () => {
    const id = await team();
    await request(id);
    expect(
      await codeOf(app.query(`UPDATE teams SET deletion_reason = 'changed' WHERE id = $1`, [id])),
    ).toBe("55000");
    await withdraw(id);
    expect(await row(id)).toMatchObject({ state: "active", deletion_requested_by: null });
    await pending(id);
    await cancel(id);
    expect(await row(id)).toMatchObject({
      state: "active",
      deletion_requested_by: null,
      deletion_approved_by: null,
      delete_after: null,
    });
    // A cancel must clear the whole request.
    await pending(id);
    expect(await codeOf(app.query(`UPDATE teams SET state = 'active' WHERE id = $1`, [id]))).toBe(
      "55000",
    );
    await cancel(id);
  });

  it("needs a reason for a request", async () => {
    const id = await team();
    expect(await codeOf(request(id, adminA, null))).toBe("23514");
    expect(await codeOf(request(id, adminA, "   "))).toBe("23514");
    expect(await codeOf(request(id, adminA, "x".repeat(2001)))).toBe("23514");
  });
});

describe("approval rule (ac-2)", () => {
  it("two admins: only a site admin requests, and a second one approves", async () => {
    await setRule("two_admins");
    const id = await team();
    expect(await codeOf(request(id, plain))).toBe("42501");
    await request(id, adminA);
    expect(await codeOf(approve(id, adminA))).toBe("42501");
    expect(await codeOf(approve(id, plain))).toBe("42501");
    await approve(id, owner); // the Owner is a site admin too
    expect(await row(id)).toMatchObject({
      state: "pending_deletion",
      deletion_rule: "two_admins",
      deletion_self_approved: false,
    });
    await cancel(id);
  });

  it("two admins: a single-admin Site self-approves, flagged", async () => {
    await setRule("two_admins");
    const id = await team();
    await asSoleAdmin(adminA, async () => {
      await request(id, adminA);
      await approve(id, adminA);
    });
    expect(await row(id)).toMatchObject({
      state: "pending_deletion",
      deletion_approved_by: adminA,
      deletion_self_approved: true,
    });
    await cancel(id);
  });

  it("two admins: a deactivated admin neither requests nor approves", async () => {
    await setRule("two_admins");
    const gone = await user("Gone admin", "admin");
    await admin.query(`UPDATE users SET deactivated_at = now() WHERE id = $1`, [gone]);
    const id = await team();
    expect(await codeOf(request(id, gone))).toBe("42501");
    await request(id);
    expect(await codeOf(approve(id, gone))).toBe("42501");
    await withdraw(id);
  });

  it("refuses an approval once the requester may no longer request (review L1)", async () => {
    await setRule("two_admins");
    const leaving = await user("Leaving admin", "admin");
    const id = await team();
    await request(id, leaving);
    await admin.query(`DELETE FROM site_roles WHERE user_id = $1`, [leaving]);
    expect(await codeOf(approve(id, adminB))).toBe("42501");
    await withdraw(id);
    await admin.query(`INSERT INTO site_roles (user_id, role) VALUES ($1, 'admin')`, [leaving]);
    await request(id, leaving);
    await admin.query(`UPDATE users SET deactivated_at = now() WHERE id = $1`, [leaving]);
    expect(await codeOf(approve(id, adminB))).toBe("42501");
    await withdraw(id);
  });

  it("owner only: the Site owner requests and approves; other admins cannot", async () => {
    await setRule("owner_only");
    try {
      const id = await team();
      expect(await codeOf(request(id, adminA))).toBe("42501");
      await request(id, owner);
      expect(await codeOf(approve(id, adminB))).toBe("42501");
      await approve(id, owner);
      expect(await row(id)).toMatchObject({
        state: "pending_deletion",
        deletion_rule: "owner_only",
        deletion_approved_by: owner,
        deletion_self_approved: false,
      });
      await cancel(id);
    } finally {
      await setRule("two_admins");
    }
  });

  it("keeps the rule a request began under when the setting changes", async () => {
    await setRule("two_admins");
    const a = await team();
    await request(a, adminA);
    await setRule("owner_only");
    await approve(a, adminB);
    expect(await row(a)).toMatchObject({ state: "pending_deletion", deletion_rule: "two_admins" });

    const b = await team();
    await request(b, owner);
    await setRule("two_admins");
    expect(await codeOf(approve(b, adminB))).toBe("42501");
    await approve(b, owner);
    expect(await row(b)).toMatchObject({ deletion_rule: "owner_only" });
    await cancel(a);
    await cancel(b);
  });

  it("refuses an unknown rule in the Site setting", async () => {
    expect(
      await codeOf(
        app.query(
          `INSERT INTO site_settings (key, value) VALUES ('workspace_deletion_rule', 'anyone')
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        ),
      ),
    ).toBe("23514");
  });
});

describe("the rule setting (ac-3)", () => {
  it("reads two_admins by default and lets only the Site owner change it", async () => {
    await admin.query(`DELETE FROM site_settings WHERE key = 'workspace_deletion_rule'`);
    expect(await readWorkspaceDeletionRule(appDb.db)).toBe("two_admins");
    await expect(
      appDb.db.transaction((tx) =>
        setWorkspaceDeletionRule(tx, { actorId: adminA, rule: "owner_only" }),
      ),
    ).rejects.toBeInstanceOf(WorkspaceDeletionRuleError);
    expect(await readWorkspaceDeletionRule(appDb.db)).toBe("two_admins");
    const change = await appDb.db.transaction((tx) =>
      setWorkspaceDeletionRule(tx, { actorId: owner, rule: "owner_only" }),
    );
    expect(change).toEqual({ previous: "two_admins", rule: "owner_only", changed: true });
    expect(await readWorkspaceDeletionRule(appDb.db)).toBe("owner_only");
    const same = await appDb.db.transaction((tx) =>
      setWorkspaceDeletionRule(tx, { actorId: owner, rule: "owner_only" }),
    );
    expect(same.changed).toBe(false);
    await appDb.db.transaction((tx) =>
      setWorkspaceDeletionRule(tx, { actorId: owner, rule: "two_admins" }),
    );
  });

  it("does not take a deactivated owner", async () => {
    await admin.query(`UPDATE users SET deactivated_at = now() WHERE id = $1`, [owner]);
    try {
      await expect(
        appDb.db.transaction((tx) =>
          setWorkspaceDeletionRule(tx, { actorId: owner, rule: "owner_only" }),
        ),
      ).rejects.toBeInstanceOf(WorkspaceDeletionRuleError);
    } finally {
      await admin.query(`UPDATE users SET deactivated_at = NULL WHERE id = $1`, [owner]);
    }
  });
});

/** Sets (or with null resets) the grace length the way an operator does: ALTER DATABASE. */
async function setGrace(value: string | null): Promise<void> {
  const { rows } = await admin.query<{ db: string }>(`SELECT current_database() AS db`);
  const name = `"${rows[0]?.db ?? ""}"`;
  await admin.query(
    value === null
      ? `ALTER DATABASE ${name} RESET kaiju.workspace_deletion_grace`
      : `ALTER DATABASE ${name} SET kaiju.workspace_deletion_grace = '${value}'`,
  );
}

async function graceSecondsOf(id: string): Promise<number> {
  const r = await row(id);
  return (r.delete_after.getTime() - r.deletion_approved_at.getTime()) / 1000;
}

describe("grace length (coordinator decision: a database-level setting)", () => {
  it("is 30 days when unset", async () => {
    await setGrace(null);
    const id = await team();
    await pending(id);
    expect(await graceSecondsOf(id)).toBe(30 * 24 * 3600);
    await cancel(id);
  });

  it("honours ALTER DATABASE ... SET kaiju.workspace_deletion_grace, at once", async () => {
    await setGrace("2 minutes");
    try {
      const id = await team();
      await pending(id);
      expect(await graceSecondsOf(id)).toBe(120);
      await cancel(id);
    } finally {
      await setGrace(null);
    }
  });

  it("clamps a grace below one minute to one minute, and refuses garbage", async () => {
    try {
      await setGrace("1 second");
      const id = await team();
      await pending(id);
      expect(await graceSecondsOf(id)).toBe(60);
      await cancel(id);
      await setGrace("-5 days");
      await pending(id);
      expect(await graceSecondsOf(id)).toBe(60);
      await cancel(id);
      await request(id);
      await setGrace("soon");
      expect(await codeOf(approve(id))).toBe("22023");
      expect(await codeOf(request(await team()))).toBe("22023");
      await withdraw(id);
    } finally {
      await setGrace(null);
    }
  });

  it("ignores what the app role can set: a session SET or its own role default", async () => {
    await setGrace(null);
    const id = await team();
    await app.query(`SET kaiju.workspace_deletion_grace = '1 minute'`);
    await app
      .query(`ALTER ROLE CURRENT_USER SET kaiju.workspace_deletion_grace = '1 minute'`)
      .catch(() => undefined);
    try {
      await pending(id);
      expect(await graceSecondsOf(id)).toBe(30 * 24 * 3600);
      await cancel(id);
    } finally {
      await app.query(`RESET kaiju.workspace_deletion_grace`);
      await admin.query(`ALTER ROLE ${db?.appRole ?? ""} RESET kaiju.workspace_deletion_grace`);
    }
  });

  it("does not let the app role change the database setting", async () => {
    const { rows } = await app.query<{ db: string }>(`SELECT current_database() AS db`);
    expect(
      await codeOf(
        app.query(
          `ALTER DATABASE "${rows[0]?.db ?? ""}" SET kaiju.workspace_deletion_grace = '1 minute'`,
        ),
      ),
    ).toBe("42501");
  });
});

describe("blockers (ac-4)", () => {
  it("refuses the Registry team", async () => {
    const registry = await team(true);
    const err = await errorOf(request(registry));
    expect(err.code).toBe("55000");
    expect(err.message).toMatch(/Registry/);
  });

  it("refuses the last non-Registry Workspace", async () => {
    const id = await team();
    await admin.query("BEGIN");
    try {
      // Every other Workspace already on its way out; the Registry team does not count.
      await admin.query(`SET LOCAL session_replication_role = replica`);
      await admin.query(
        `UPDATE teams SET state = 'pending_deletion' WHERE id <> $1 AND NOT registry`,
        [id],
      );
      await admin.query(`SET LOCAL session_replication_role = origin`);
      const err = await errorOf(
        admin.query(
          `UPDATE teams SET deletion_requested_by = $2, deletion_reason = 'r' WHERE id = $1`,
          [id, adminA],
        ),
      );
      expect(err.code).toBe("55000");
      expect(err.message).toMatch(/last/);
    } finally {
      await admin.query("ROLLBACK");
    }
  });

  it("checks the last Workspace again at approval", async () => {
    const a = await team();
    const b = await team();
    await request(a);
    await request(b);
    await admin.query("BEGIN");
    try {
      await admin.query(`SET LOCAL session_replication_role = replica`);
      await admin.query(
        `UPDATE teams SET state = 'deleted' WHERE id NOT IN ($1, $2) AND NOT registry`,
        [a, b],
      );
      await admin.query(`SET LOCAL session_replication_role = origin`);
      await admin.query(
        `UPDATE teams SET state = 'pending_deletion', deletion_approved_by = $2 WHERE id = $1`,
        [a, adminB],
      );
      const err = await errorOf(
        admin.query(
          `UPDATE teams SET state = 'pending_deletion', deletion_approved_by = $2 WHERE id = $1`,
          [b, adminB],
        ),
      );
      expect(err.code).toBe("55000");
      expect(err.message).toMatch(/last/);
    } finally {
      await admin.query("ROLLBACK");
    }
    await withdraw(a);
    await withdraw(b);
  });

  it("refuses a request or approval while a team, member or Site hold is requested or active", async () => {
    const id = await team();
    const member = await user("Member");
    // A requested team hold blocks; withdrawn, it does not.
    const requested = await teamHold(id);
    expect(await codeOf(request(id))).toBe("KH001");
    await withdrawTeamHold(requested);
    // An active hold on one member in the Workspace blocks.
    const onMember = await teamHold(id, member);
    await placeTeamHold(onMember);
    expect(await codeOf(request(id))).toBe("KH001");
    await releaseTeamHold(onMember);
    // A Site-wide hold blocks every Workspace.
    const site = await siteHold();
    expect(await codeOf(request(id))).toBe("KH001");
    await withdrawSiteHold(site);
    // A hold on another Workspace does not.
    const other = await teamHold(spare);
    await request(id);
    // Placed between request and approval: approval refused.
    const late = await teamHold(id);
    expect(await codeOf(approve(id))).toBe("KH001");
    await withdrawTeamHold(late);
    await approve(id);
    await withdrawTeamHold(other);
    await cancel(id);
  });

  it("refuses deleting before delete_after", async () => {
    const id = await team();
    await pending(id);
    const err = await errorOf(start(id));
    expect(err.code).toBe("55000");
    expect(err.message).toMatch(/grace/);
    await cancel(id);
  });

  it("a hold during the grace period blocks deleting until released and confirmed again", async () => {
    const id = await team();
    await pending(id);
    await graceOver(id);
    const hold = await teamHold(id);
    await placeTeamHold(hold);
    expect(await codeOf(start(id))).toBe("KH001");
    // Confirming is refused while the hold is in force.
    expect(await codeOf(confirm(id, adminA))).toBe("KH001");
    await releaseTeamHold(hold);
    const err = await errorOf(start(id));
    expect(err.code).toBe("55000");
    expect(err.message).toMatch(/confirm/);
    expect(await codeOf(confirm(id, plain))).toBe("42501");
    await confirm(id, adminA);
    const confirmed = await row(id);
    expect(confirmed.deletion_confirmed_by).toBe(adminA);
    expect(confirmed.deletion_confirmed_at).toBeInstanceOf(Date);
    // The grace period does not restart.
    expect(confirmed.delete_after.getTime()).toBeLessThan(Date.now());
    await start(id);
    expect((await row(id)).state).toBe("deleting");
  });

  it("a Site hold released during the grace period also needs a new confirmation", async () => {
    const id = await team();
    await pending(id);
    await graceOver(id);
    const hold = await siteHold();
    expect(await codeOf(start(id))).toBe("KH001");
    await releaseSiteHold(hold);
    expect(await codeOf(start(id))).toBe("55000");
    await confirm(id, adminB);
    await start(id);
    expect((await row(id)).state).toBe("deleting");
  });

  it("owner only: only the Site owner confirms again", async () => {
    await setRule("owner_only");
    try {
      const id = await team();
      await request(id, owner);
      await approve(id, owner);
      await graceOver(id);
      const hold = await teamHold(id);
      await placeTeamHold(hold);
      await releaseTeamHold(hold);
      expect(await codeOf(confirm(id, adminA))).toBe("42501");
      await confirm(id, owner);
      await start(id);
      expect((await row(id)).state).toBe("deleting");
    } finally {
      await setRule("two_admins");
    }
  });
});

describe("review fixes", () => {
  it("refuses the tombstone step while a legal hold covers the Workspace (L2)", async () => {
    const id = await team();
    await pending(id);
    await graceOver(id);
    await start(id);
    const hold = await teamHold(id);
    expect(await codeOf(finish(id))).toBe("KH001");
    await withdrawTeamHold(hold);
    await finish(id);
    expect((await row(id)).state).toBe("deleted");
  });

  it("keeps the last Workspace under REPEATABLE READ: the second of two approvals fails (M1)", async () => {
    const a = await team();
    const b = await team();
    await request(a);
    await request(b);
    // Leave a and b as the only active non-Registry Workspaces (restored afterwards).
    const { rows: others } = await admin.query<{ id: string }>(
      `SELECT id FROM teams WHERE NOT registry AND state = 'active' AND id NOT IN ($1, $2)`,
      [a, b],
    );
    const ids = others.map((r) => r.id);
    await admin.query(`SET session_replication_role = replica`);
    await admin.query(`UPDATE teams SET state = 'pending_deletion' WHERE id = ANY($1)`, [ids]);
    await admin.query(`SET session_replication_role = origin`);
    const second = new pg.Client({ connectionString: database().appUrl });
    await second.connect();
    try {
      await second.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      // The snapshot is taken now, while both Workspaces are active.
      await second.query(`SELECT count(*) FROM teams`);
      await approve(a);
      const err = await errorOf(
        second.query(
          `UPDATE teams SET state = 'pending_deletion', deletion_approved_by = $2 WHERE id = $1`,
          [b, adminB],
        ),
      );
      expect(["40001", "55000"]).toContain(err.code);
      await second.query("ROLLBACK");
      expect((await row(b)).state).toBe("active");
      // Under READ COMMITTED too.
      expect(await codeOf(approve(b))).toBe("55000");
    } finally {
      await second.end().catch(() => undefined);
      await admin.query(`SET session_replication_role = replica`);
      await admin.query(`UPDATE teams SET state = 'active' WHERE id = ANY($1)`, [ids]);
      await admin.query(`SET session_replication_role = origin`);
      await cancel(a);
      await withdraw(b);
    }
  });

  it("two concurrent approvals of the last two Workspaces: exactly one succeeds (M1)", async () => {
    const a = await team();
    const b = await team();
    await request(a);
    await request(b);
    const { rows: others } = await admin.query<{ id: string }>(
      `SELECT id FROM teams WHERE NOT registry AND state = 'active' AND id NOT IN ($1, $2)`,
      [a, b],
    );
    const ids = others.map((r) => r.id);
    await admin.query(`SET session_replication_role = replica`);
    await admin.query(`UPDATE teams SET state = 'pending_deletion' WHERE id = ANY($1)`, [ids]);
    await admin.query(`SET session_replication_role = origin`);
    const c1 = new pg.Client({ connectionString: database().appUrl });
    const c2 = new pg.Client({ connectionString: database().appUrl });
    await c1.connect();
    await c2.connect();
    try {
      await c1.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await c2.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await c1.query(`SELECT count(*) FROM teams`);
      await c2.query(`SELECT count(*) FROM teams`);
      const go = (c: pg.Client, id: string) =>
        c
          .query(
            `UPDATE teams SET state = 'pending_deletion', deletion_approved_by = $2 WHERE id = $1`,
            [id, adminB],
          )
          .then(
            () => c.query("COMMIT").then(() => "ok"),
            async (e: unknown) => {
              await c.query("ROLLBACK");
              return pgCodeOf(e) ?? "error";
            },
          );
      const results = await Promise.all([go(c1, a), go(c2, b)]);
      expect(results.filter((r) => r === "ok")).toHaveLength(1);
      expect(results.find((r) => r !== "ok")).toMatch(/^(40001|40P01|55000)$/);
      const { rows } = await admin.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM teams WHERE id IN ($1, $2) AND state = 'active'`,
        [a, b],
      );
      expect(rows[0]?.n).toBe(1);
    } finally {
      await c1.end().catch(() => undefined);
      await c2.end().catch(() => undefined);
      await admin.query(`SET session_replication_role = replica`);
      await admin.query(`UPDATE teams SET state = 'active' WHERE id = ANY($1)`, [ids]);
      await admin.query(`SET session_replication_role = origin`);
      for (const id of [a, b]) {
        const state = (await row(id)).state;
        await (state === "active" ? withdraw(id) : cancel(id));
      }
    }
  });
});
