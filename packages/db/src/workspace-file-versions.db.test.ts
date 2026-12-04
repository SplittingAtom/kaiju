import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDb } from "./client.js";
import { LEGAL_HOLD_SQLSTATE } from "./legal-hold/index.js";
import { withTeam } from "./with-team.js";
import { pgCodeOf } from "./pg-errors.js";

/**
 * KOBE-876: workspace_file_versions' constraints, run key, immutability and legal-hold guard (team
 * isolation: probe.db.test; the policy text: catalog.db.test). KOBE-877 writes the rows.
 */
const app = createDb(inject("appUrl"), { max: 4 });
const appClient = new pg.Client({ connectionString: inject("appUrl") });
const admin = new pg.Client({ connectionString: inject("adminUrl") });
const owner = new pg.Client({ connectionString: inject("ownerUrl") });
let requester = "";
let approver = "";
const SHA = "c".repeat(64);

async function user(name: string, role?: "admin"): Promise<string> {
  const id = randomUUID();
  await admin.query(`INSERT INTO users (id, name, email) VALUES ($1, $2, $3)`, [
    id,
    name,
    `${id}@file-versions.test`,
  ]);
  if (role) await admin.query(`INSERT INTO site_roles (user_id, role) VALUES ($1, $2)`, [id, role]);
  return id;
}

async function team(): Promise<string> {
  const id = randomUUID();
  await admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, 'T')`, [
    id,
    `fv-${id.slice(0, 8)}`,
  ]);
  return id;
}

interface VersionValues {
  readonly path?: string;
  readonly version?: number;
  readonly sha?: string;
  readonly origin?: string;
  readonly runId?: string | null;
  readonly toolCallId?: string | null;
  readonly summary?: string | null;
  readonly blobKey?: string;
}

async function keep(teamId: string, userId: string, v: VersionValues = {}) {
  await withTeam(app.db, teamId, (tx) =>
    tx.execute(sql`
      INSERT INTO workspace_file_versions
        (team_id, user_id, path, version, sha256, blob_key, size, origin, run_id, tool_call_id, summary)
      VALUES (${teamId}, ${userId}, ${v.path ?? "page.html"}, ${v.version ?? 1}, ${v.sha ?? SHA},
              ${v.blobKey ?? `teams/${teamId}/users/${userId}/workspace/${SHA}`}, 3,
              ${v.origin ?? "member_save"},
              ${v.runId ?? null}, ${v.toolCallId ?? null}, ${v.summary ?? null})`),
  );
}

/** A thread and a run in the team (admin: no RLS). */
async function run(teamId: string, userId: string): Promise<string> {
  const thread = await admin.query<{ id: string }>(
    `INSERT INTO threads (team_id, owner_user_id) VALUES ($1, $2) RETURNING id`,
    [teamId, userId],
  );
  const r = await admin.query<{ id: string }>(
    `INSERT INTO runs (team_id, thread_id, trigger, status, started_at)
     VALUES ($1, $2, 'user', 'running', now()) RETURNING id`,
    [teamId, thread.rows[0]?.id],
  );
  return r.rows[0]?.id ?? "";
}

async function hold(teamId: string, userId: string | null): Promise<string> {
  const { rows } = await appClient.query<{ id: string }>(
    `INSERT INTO legal_holds (team_id, user_id, reason, placed_by) VALUES ($1, $2, 'matter', $3) RETURNING id`,
    [teamId, userId, requester],
  );
  const id = rows[0]?.id ?? "";
  await appClient.query(
    `UPDATE legal_holds SET status = 'active', approved_by = $2 WHERE id = $1`,
    [id, approver],
  );
  return id;
}

async function release(id: string): Promise<void> {
  await admin.query(
    `UPDATE legal_holds SET release_requested_by = $2, release_requested_at = now(), release_reason = 'done' WHERE id = $1`,
    [id, requester],
  );
  await appClient.query(
    `UPDATE legal_holds SET status = 'released', released_by = $2 WHERE id = $1`,
    [id, approver],
  );
}

async function errorCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (err) {
    return pgCodeOf(err);
  }
  return undefined;
}

const exec = (teamId: string, text: string) =>
  withTeam(app.db, teamId, (tx) => tx.execute(sql.raw(text)));
const count = async (teamId: string) =>
  Number(
    (
      await admin.query<{ n: string }>(
        `SELECT count(*) AS n FROM workspace_file_versions WHERE team_id = $1`,
        [teamId],
      )
    ).rows[0]?.n ?? 0,
  );

beforeAll(async () => {
  await appClient.connect();
  await admin.connect();
  await owner.connect();
  requester = await user("Requester", "admin");
  approver = await user("Approver", "admin");
});

afterAll(async () => {
  await appClient.end();
  await admin.end();
  await owner.end();
  await app.close();
});

describe("workspace_file_versions (KOBE-876)", () => {
  it("checks paths, content, origin, numbering and the proposal fields", async () => {
    const t = await team();
    const ann = await user("Ann");
    await keep(t, ann);
    await keep(t, ann, { version: 2, origin: "before_review" });
    await keep(t, ann, { path: "other.md", origin: "restore" });
    expect(await errorCode(keep(t, ann, { version: 2 }))).toBe("23505"); // one version 2 per path
    expect(await errorCode(keep(t, ann, { version: 0 }))).toBe("23514");
    expect(await errorCode(keep(t, ann, { path: "" }))).toBe("23514");
    expect(await errorCode(keep(t, ann, { path: "/abs" }))).toBe("23514");
    expect(await errorCode(keep(t, ann, { path: "a/../b" }))).toBe("23514");
    expect(await errorCode(keep(t, ann, { sha: "nope" }))).toBe("23514");
    expect(await errorCode(keep(t, ann, { origin: "agent_write" }))).toBe("23514");
    // Only a committed proposal names a run, a tool call and a summary.
    const r = await run(t, ann);
    expect(await errorCode(keep(t, ann, { version: 9, runId: r }))).toBe("23514");
    expect(await errorCode(keep(t, ann, { version: 9, summary: "s" }))).toBe("23514");
    expect(
      await errorCode(
        keep(t, ann, { version: 9, origin: "proposal_commit", toolCallId: "c" }), // no run
      ),
    ).toBe("23514");
    expect(
      await errorCode(
        keep(t, ann, { version: 9, origin: "proposal_commit", runId: r, summary: "x".repeat(501) }),
      ),
    ).toBe("23514");
    await keep(t, ann, {
      version: 3,
      origin: "proposal_commit",
      runId: r,
      toolCallId: "call-1",
      summary: "Add the market list",
    });
    expect(await count(t)).toBe(4);
  });

  it("keeps blob_key inside the row's own team key space", async () => {
    const t = await team();
    const other = await team();
    const ann = await user("Ann");
    const sha = "e".repeat(64);
    // Under a configured prefix, a workspace key and a project key of the team are accepted.
    await keep(t, ann, { blobKey: `kaiju/teams/${t}/users/${ann}/workspace/${sha}` });
    await keep(t, ann, { version: 2, blobKey: `teams/${t}/projects/${randomUUID()}/blobs/${sha}` });
    for (const blobKey of [
      `teams/${other}/users/${ann}/workspace/${sha}`, // another team
      `kaiju/teams/${other}/projects/${randomUUID()}/x`,
      `teams/${other}/teams/${t}/x`, // the first teams/ segment decides
      `xteams/${t}/users/${ann}/workspace/${sha}`, // not a segment
      `teams/${t}/../${other}/x`,
      `users/${ann}/workspace/${sha}`,
    ]) {
      expect(await errorCode(keep(t, ann, { version: 9, blobKey })), blobKey).toBe("23514");
    }
  });

  it("refuses a run of another team", async () => {
    const t = await team();
    const other = await team();
    const ann = await user("Ann");
    const r = await run(other, ann);
    expect(
      await errorCode(keep(t, ann, { origin: "proposal_commit", runId: r, toolCallId: "c" })),
    ).toBe("23503");
  });

  it("is immutable; deleting the run clears only the run and its tool call", async () => {
    const t = await team();
    const ann = await user("Ann");
    const r = await run(t, ann);
    await keep(t, ann, { origin: "proposal_commit", runId: r, toolCallId: "c1", summary: "S" });
    for (const set of ["path = 'x'", "version = 7", "summary = 'T'", "sha256 = repeat('d', 64)"]) {
      expect(
        await errorCode(
          exec(t, `UPDATE workspace_file_versions SET ${set} WHERE team_id = '${t}'`),
        ),
      ).toBe("55000");
    }
    for (const set of [
      "tool_call_id = 'c2'",
      "run_id = NULL",
      "run_id = NULL, tool_call_id = NULL",
    ]) {
      // Only the run key's SET NULL may clear the run; a direct UPDATE may not.
      expect(
        await errorCode(
          exec(t, `UPDATE workspace_file_versions SET ${set} WHERE team_id = '${t}'`),
        ),
        set,
      ).toBe("55000");
    }
    await admin.query(`DELETE FROM runs WHERE team_id = $1 AND id = $2`, [t, r]);
    const { rows } = await admin.query(
      `SELECT run_id, tool_call_id, summary, origin FROM workspace_file_versions WHERE team_id = $1`,
      [t],
    );
    expect(rows).toEqual([
      { run_id: null, tool_call_id: null, summary: "S", origin: "proposal_commit" },
    ]);
  });

  it("is kept while a hold covers the member; released, it may go", async () => {
    const t = await team();
    const ann = await user("Ann");
    const bob = await user("Bob");
    await keep(t, ann);
    await keep(t, bob);
    const h = await hold(t, ann);
    expect(
      await errorCode(
        exec(
          t,
          `DELETE FROM workspace_file_versions WHERE team_id = '${t}' AND user_id = '${ann}'`,
        ),
      ),
    ).toBe(LEGAL_HOLD_SQLSTATE);
    expect(await errorCode(owner.query(`TRUNCATE workspace_file_versions`))).toBe(
      LEGAL_HOLD_SQLSTATE,
    );
    expect(
      await errorCode(
        exec(
          t,
          `DELETE FROM workspace_file_versions WHERE team_id = '${t}' AND user_id = '${bob}'`,
        ),
      ),
    ).toBeUndefined();
    await release(h);
    expect(
      await errorCode(exec(t, `DELETE FROM workspace_file_versions WHERE team_id = '${t}'`)),
    ).toBeUndefined();
    expect(await count(t)).toBe(0);
  });

  it("a team-wide hold covers every member's versions", async () => {
    const t = await team();
    const ann = await user("Ann");
    await keep(t, ann);
    const h = await hold(t, null);
    expect(
      await errorCode(exec(t, `DELETE FROM workspace_file_versions WHERE team_id = '${t}'`)),
    ).toBe(LEGAL_HOLD_SQLSTATE);
    await release(h);
  });
});
