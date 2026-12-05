import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDb } from "./client.js";
import { pgErrorOf } from "./pg-errors.js";
import { withTeam } from "./with-team.js";

/**
 * KOBE-893 (Smart Starters SS-A): the constraints and cascades of smart_starters,
 * smart_starter_resources and smart_starter_opt_outs (team isolation: probe.db.test; the policy
 * text: catalog.db.test; Workspace deletion: deletion-plan.db.test).
 */
const app = createDb(inject("appUrl"), { max: 4 });
const admin = new pg.Client({ connectionString: inject("adminUrl") });

async function user(): Promise<string> {
  const id = randomUUID();
  await admin.query(`INSERT INTO users (id, name, email) VALUES ($1, 'U', $2)`, [
    id,
    `${id}@smart-starters.test`,
  ]);
  return id;
}

async function team(): Promise<string> {
  const id = randomUUID();
  await admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, 'T')`, [
    id,
    `ss-${id.slice(0, 8)}`,
  ]);
  return id;
}

const exec = (teamId: string, text: string, values: unknown[] = []) =>
  withTeam(app.db, teamId, async (tx) => {
    let i = 0;
    const parts = text.split(/\$\d+/);
    const chunks = parts.flatMap((p, k) =>
      k < parts.length - 1 ? [sql.raw(p), sql`${values[i++]}`] : [sql.raw(p)],
    );
    return tx.execute(sql.join(chunks, sql.raw("")));
  });

async function violation(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (err) {
    return pgErrorOf(err)?.constraint ?? pgErrorOf(err)?.code;
  }
  return undefined;
}

const count = async (table: string, teamId: string) =>
  Number(
    (
      await admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE team_id = $1`, [
        teamId,
      ])
    ).rows[0]?.n ?? 0,
  );

beforeAll(async () => {
  await admin.connect();
});

afterAll(async () => {
  await admin.end();
  await app.close();
});

describe("smart_starters", () => {
  const generated = (teamId: string, members: number) =>
    exec(
      teamId,
      `INSERT INTO smart_starters (team_id, origin, label, prompt, member_count, generated_at)
       VALUES ($1, 'generated', 'Sales', 'Summarise sales', $2, now())`,
      [teamId, members],
    );

  it("keeps a generated starter only with at least 3 members behind it (SS1)", async () => {
    const t = await team();
    await generated(t, 3);
    expect(await violation(generated(t, 2))).toBe("smart_starters_generated");
    expect(await count("smart_starters", t)).toBe(1);
  });

  it("refuses an author on a generated starter and a count on an admin's", async () => {
    const t = await team();
    const u = await user();
    expect(
      await violation(
        exec(
          t,
          `INSERT INTO smart_starters (team_id, origin, label, prompt, member_count, generated_at, created_by)
           VALUES ($1, 'generated', 'A', 'B', 3, now(), $2)`,
          [t, u],
        ),
      ),
    ).toBe("smart_starters_generated");
    expect(
      await violation(
        exec(
          t,
          `INSERT INTO smart_starters (team_id, origin, label, prompt, member_count, pinned, created_by)
           VALUES ($1, 'admin', 'A', 'B', 3, true, $2)`,
          [t, u],
        ),
      ),
    ).toBe("smart_starters_admin");
    // An admin's own starter is always pinned and has an author.
    expect(
      await violation(
        exec(
          t,
          `INSERT INTO smart_starters (team_id, origin, label, prompt, created_by)
           VALUES ($1, 'admin', 'A', 'B', $2)`,
          [t, u],
        ),
      ),
    ).toBe("smart_starters_admin");
    await exec(
      t,
      `INSERT INTO smart_starters (team_id, origin, label, prompt, pinned, created_by)
       VALUES ($1, 'admin', 'A', 'B', true, $2)`,
      [t, u],
    );
  });

  it("bounds the chip and composer text and pairs hidden_at with hidden_by", async () => {
    const t = await team();
    const u = await user();
    expect(
      await violation(
        exec(
          t,
          `INSERT INTO smart_starters (team_id, origin, label, prompt, member_count, generated_at)
           VALUES ($1, 'generated', $2, 'B', 3, now())`,
          [t, "x".repeat(81)],
        ),
      ),
    ).toBe("smart_starters_text");
    expect(
      await violation(
        exec(
          t,
          `INSERT INTO smart_starters (team_id, origin, label, prompt, member_count, generated_at, hidden_at)
           VALUES ($1, 'generated', 'A', 'B', 3, now(), now())`,
          [t],
        ),
      ),
    ).toBe("smart_starters_hidden");
    await exec(
      t,
      `INSERT INTO smart_starters (team_id, origin, label, prompt, member_count, generated_at, hidden_at, hidden_by)
       VALUES ($1, 'generated', 'A', 'B', 3, now(), now(), $2)`,
      [t, u],
    );
  });
});

describe("smart_starter_resources", () => {
  async function project(teamId: string): Promise<string> {
    const u = await user();
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO projects (team_id, slug, name, created_by) VALUES ($1, $2, 'P', $3) RETURNING id`,
      [teamId, `p-${randomUUID().slice(0, 8)}`, u],
    );
    return rows[0]?.id ?? "";
  }

  const resource = (teamId: string, cols: string, vals: string, values: unknown[]) =>
    exec(
      teamId,
      `INSERT INTO smart_starter_resources (team_id, ${cols}, use_count, member_count, last_used_at)
       VALUES ($1, ${vals}, 4, 3, now())`,
      [teamId, ...values],
    );

  it("needs 3 members and the reference columns of its kind (SS3, SSD9)", async () => {
    const t = await team();
    const p = await project(t);
    await resource(t, "kind, project_id", "'project', $2", [p]);
    await resource(t, "kind, project_id, path", "'project_file', $2, 'docs/a.md'", [p]);
    expect(
      await violation(
        exec(
          t,
          `INSERT INTO smart_starter_resources (team_id, kind, project_id, use_count, member_count, last_used_at)
           VALUES ($1, 'project', $2, 5, 2, now())`,
          [t, p],
        ),
      ),
    ).toBe("smart_starter_resources_counts");
    expect(await violation(resource(t, "kind, project_id", "'project_file', $2", [p]))).toBe(
      "smart_starter_resources_ref",
    );
    expect(
      await violation(resource(t, "kind, project_id, path", "'project_file', $2, '../x'", [p])),
    ).toBe("smart_starter_resources_path");
    // One row per resource.
    expect(await violation(resource(t, "kind, project_id", "'project', $2", [p]))).toBe(
      "smart_starter_resources_uniq",
    );
  });

  it("refuses another team's project and goes with its project", async () => {
    const t = await team();
    const other = await team();
    const foreign = await project(other);
    expect(await violation(resource(t, "kind, project_id", "'project', $2", [foreign]))).toBe(
      "smart_starter_resources_project_fk",
    );
    const p = await project(t);
    await resource(t, "kind, project_id", "'project', $2", [p]);
    await admin.query(`DELETE FROM projects WHERE team_id = $1 AND id = $2`, [t, p]);
    expect(await count("smart_starter_resources", t)).toBe(0);
  });
});

describe("smart_starter_opt_outs", () => {
  it("needs a membership and goes with it", async () => {
    const t = await team();
    const u = await user();
    expect(
      await violation(
        exec(t, `INSERT INTO smart_starter_opt_outs (team_id, user_id) VALUES ($1, $2)`, [t, u]),
      ),
    ).toBe("smart_starter_opt_outs_member_fk");
    await admin.query(
      `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member')`,
      [t, u],
    );
    await exec(t, `INSERT INTO smart_starter_opt_outs (team_id, user_id) VALUES ($1, $2)`, [t, u]);
    expect(await count("smart_starter_opt_outs", t)).toBe(1);
    await admin.query(`DELETE FROM team_members WHERE team_id = $1 AND user_id = $2`, [t, u]);
    expect(await count("smart_starter_opt_outs", t)).toBe(0);
  });

  it("is invisible from another team", async () => {
    const t = await team();
    const other = await team();
    const u = await user();
    await admin.query(
      `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member')`,
      [t, u],
    );
    await exec(t, `INSERT INTO smart_starter_opt_outs (team_id, user_id) VALUES ($1, $2)`, [t, u]);
    const seen = await exec(other, `SELECT count(*)::int AS n FROM smart_starter_opt_outs`);
    expect((seen.rows[0] as { n: number }).n).toBe(0);
  });
});
