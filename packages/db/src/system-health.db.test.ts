import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";

/**
 * KOBE-928 (System health SH-1): the checks runner's Site tables. No team data, no RLS; the app
 * role writes the latest result per check and appends status changes (never rewrites one), and
 * background jobs upsert their passes. The checks keep statuses, ids and error classes to fixed sets.
 */
const app = new pg.Client({ connectionString: inject("appUrl") });
await app.connect();
afterAll(() => app.end());

const id = () => `c_${randomUUID().slice(0, 8)}`;
const fail = { code: "23514" };

describe("system health tables (KOBE-928)", () => {
  it("lets the app role write and replace a check's latest result", async () => {
    const check = id();
    await app.query(
      `INSERT INTO system_health_latest (check_id, status, label, value, checked_at, changed_at)
       VALUES ($1, 'green', 'All good', '3 of 3', now(), now())`,
      [check],
    );
    await app.query(
      `INSERT INTO system_health_latest (check_id, status, label, reason, checked_at, changed_at)
       VALUES ($1, 'unknown', 'Not visible to Kaiju', 'Not visible to Kaiju', now(), now())
       ON CONFLICT (check_id) DO UPDATE SET status = excluded.status, label = excluded.label`,
      [check],
    );
    const { rows } = await app.query<{ status: string }>(
      `SELECT status FROM system_health_latest WHERE check_id = $1`,
      [check],
    );
    expect(rows).toEqual([{ status: "unknown" }]);
    await app.query(`DELETE FROM system_health_latest WHERE check_id = $1`, [check]);
  });

  it("refuses a status or check id outside the fixed sets", async () => {
    await expect(
      app.query(
        `INSERT INTO system_health_latest (check_id, status, label, checked_at, changed_at)
         VALUES ($1, 'purple', 'x', now(), now())`,
        [id()],
      ),
    ).rejects.toMatchObject(fail);
    await expect(
      app.query(
        `INSERT INTO system_health_latest (check_id, status, label, checked_at, changed_at)
         VALUES ('Bad Id', 'green', 'x', now(), now())`,
      ),
    ).rejects.toMatchObject(fail);
  });

  it("appends transitions and deletes old ones, but never rewrites one", async () => {
    const check = id();
    await app.query(
      `INSERT INTO system_health_transitions (check_id, from_status, to_status, at)
       VALUES ($1, NULL, 'green', now() - interval '31 days'), ($1, 'green', 'red', now())`,
      [check],
    );
    await expect(
      app.query(`UPDATE system_health_transitions SET to_status = 'green' WHERE check_id = $1`, [
        check,
      ]),
    ).rejects.toMatchObject({ code: "42501" });
    const del = await app.query(
      `DELETE FROM system_health_transitions WHERE check_id = $1 AND at < now() - interval '30 days'`,
      [check],
    );
    expect(del.rowCount).toBe(1);
    await expect(
      app.query(
        `INSERT INTO system_health_transitions (check_id, from_status, to_status, at)
         VALUES ($1, 'green', 'blue', now())`,
        [check],
      ),
    ).rejects.toMatchObject(fail);
  });

  it("records a job's passes with a fixed error class only", async () => {
    const job = `job-${randomUUID().slice(0, 8)}`;
    await app.query(
      `INSERT INTO system_job_runs (job, interval_s, last_started_at, last_failed_at, failures_in_row, last_error_class)
       VALUES ($1, 60, now(), now(), 1, 'database')`,
      [job],
    );
    await app.query(
      `UPDATE system_job_runs SET last_succeeded_at = now(), failures_in_row = 0 WHERE job = $1`,
      [job],
    );
    await expect(
      app.query(
        `UPDATE system_job_runs SET last_error_class = 'ECONNREFUSED 10.0.0.1' WHERE job = $1`,
        [job],
      ),
    ).rejects.toMatchObject(fail);
    await expect(
      app.query(`INSERT INTO system_job_runs (job, interval_s) VALUES ($1, 0)`, [`${job}-x`]),
    ).rejects.toMatchObject(fail);
    await app.query(`DELETE FROM system_job_runs WHERE job = $1`, [job]);
  });
});
