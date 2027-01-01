import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql, withTeam } from "@kaiju/db";
import { logger } from "../logger.js";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";
import { repairCancels, sweepDeletionNotices } from "./job.js";
import { runWithAuditContext } from "../audit/context.js";
import { cancelDeletion as cancelInStore } from "./store.js";

/** The store's cancel alone, as a1, with none of the route's clean-up (a process that stopped). */
const cancelDeletion = (
  db: Parameters<typeof cancelInStore>[0],
  input: Parameters<typeof cancelInStore>[1],
) =>
  runWithAuditContext({ actor: { kind: "user", id: input.by }, ip: null, userAgent: null }, () =>
    cancelInStore(db, input),
  );

/**
 * KOBE-790 (DW-3, spec delete-workspace §5.2-§5.6, §5.15): the request, decision and cancel API
 * of a Workspace deletion, its side effects at approval and cancel, and the notices and emails.
 * The approval rule itself is the DW-1 guard's (packages/db workspace-deletion.db.test.ts); here
 * it is reached through the API.
 */
let h: Harness;
let as: {
  owner: TestBrowser;
  a1: TestBrowser;
  a2: TestBrowser;
  member: TestBrowser;
};
const ids: Record<string, string> = {};
const teamIds: Record<"x" | "y" | "z" | "p", string> = { x: "", y: "", z: "", p: "" };

const REASON = "The project ended and the data is archived elsewhere.";
const path = (team: string, step = "") => `/v1/site/teams/${team}/deletion${step}`;

async function createTeam(slug: string, adminUserId: string): Promise<string> {
  const res = await as.owner.post("/v1/site/teams", { slug, name: `Team ${slug}`, adminUserId });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.team.id as string;
}

async function audit(teamId: string, prefix: string) {
  const { rows } = await h.admin.query<{ action: string; target: Record<string, unknown> }>(
    `SELECT action, target FROM audit_log WHERE team_id = $1 AND action LIKE $2 ORDER BY seq`,
    [teamId, `${prefix}%`],
  );
  return rows;
}

async function teamRow(teamId: string) {
  const { rows } = await h.admin.query<{
    state: string;
    deletion_requested_by: string | null;
    deletion_approved_by: string | null;
    deletion_self_approved: boolean;
    delete_after: Date | null;
    deletion_confirmed_by: string | null;
  }>(`SELECT * FROM teams WHERE id = $1`, [teamId]);
  return rows[0];
}

function deleteAfterOf(team: Awaited<ReturnType<typeof teamRow>>): number {
  const at = team?.delete_after;
  if (!at) throw new Error("no delete_after");
  return at.getTime();
}

const request = (b: TestBrowser, team: string, slug: string) =>
  b.post(path(team), { reason: REASON, slug });

beforeAll(async () => {
  h = await openHarness();
  ids.owner = await h.createUser("owner@dw3.test", "owner");
  ids.a1 = await h.createUser("a1@dw3.test", "admin");
  ids.a2 = await h.createUser("a2@dw3.test", "admin");
  ids.member = await h.createUser("member@dw3.test");
  ids.wsadmin = await h.createUser("wsadmin@dw3.test");
  as = {
    owner: await h.signIn("owner@dw3.test"),
    a1: await h.signIn("a1@dw3.test"),
    a2: await h.signIn("a2@dw3.test"),
    member: await h.signIn("member@dw3.test"),
  };
  teamIds.x = await createTeam("dw-x", ids.wsadmin);
  teamIds.y = await createTeam("dw-y", ids.wsadmin);
  teamIds.z = await createTeam("dw-z", ids.wsadmin);
  teamIds.p = await createTeam("dw-p", ids.wsadmin);
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member')`,
    [teamIds.x, ids.member],
  );
}, 120_000);

afterAll(() => h?.close());

describe("permissions and the approval rule (ac-1)", () => {
  it("refuses a user without site.teams.delete", async () => {
    expect((await request(as.member, teamIds.x, "dw-x")).status).toBe(403);
    expect((await as.member.get(path(teamIds.x))).status).toBe(403);
    expect((await as.member.post(path(teamIds.x, "/cancel"), { reason: REASON })).status).toBe(403);
  });

  it("needs a reason and the slug typed again, and offers no other option (ac-5)", async () => {
    const wrong = await request(as.a1, teamIds.x, "dw-y");
    expect(wrong.status).toBe(400);
    expect(wrong.json.code).toBe("slug_mismatch");
    expect((await as.a1.post(path(teamIds.x), { reason: "short", slug: "dw-x" })).status).toBe(400);
    const extra = await as.a1.post(path(teamIds.x), {
      reason: REASON,
      slug: "dw-x",
      deactivateMembers: true,
    });
    expect(extra.status).toBe(400);
    expect((await teamRow(teamIds.x))?.deletion_requested_by).toBeNull();
  });

  it("two Site admins: one requests, the guard refuses their own approval, a second decides", async () => {
    const asked = await request(as.a1, teamIds.x, "dw-x");
    expect(asked.status, JSON.stringify(asked.json)).toBe(201);
    expect(asked.json.deletion).toMatchObject({
      state: "active",
      rule: "two_admins",
      request: { requestedBy: { id: ids.a1 }, reason: REASON },
      // A second Site admin exists, so the requester is not offered their own approval (KOBE-791).
      actions: { approve: false, withdraw: true, deny: false },
    });
    expect((await request(as.a2, teamIds.x, "dw-x")).json.code).toBe("already_requested");

    const own = await as.a1.post(path(teamIds.x, "/approve"), { slug: "dw-x" });
    expect(own.status).toBe(403);
    expect(own.json).toMatchObject({ code: "not_allowed" });
    expect(own.json.message).toMatch(/second site admin/);
    expect((await as.a1.post(path(teamIds.x, "/deny"))).json.code).toBe("cannot_deny_own");
    expect((await as.a2.post(path(teamIds.x, "/withdraw"))).json.code).toBe("not_requester");

    const denied = await as.a2.post(path(teamIds.x, "/deny"));
    expect(denied.status).toBe(200);
    expect(denied.json.deletion.request).toBeNull();
    expect((await request(as.a1, teamIds.x, "dw-x")).status).toBe(201);
    expect((await as.a1.post(path(teamIds.x, "/withdraw"))).status).toBe(200);
    expect((await audit(teamIds.x, "governance.workspace_deletion.")).map((r) => r.action)).toEqual(
      [
        "governance.workspace_deletion.requested",
        "governance.workspace_deletion.denied",
        "governance.workspace_deletion.requested",
        "governance.workspace_deletion.withdrawn",
      ],
    );
    // Review L4: every reason stays in the audit log, also once the row is cleared.
    const targets = (await audit(teamIds.x, "governance.workspace_deletion.")).map((r) => r.target);
    expect(targets).toEqual([
      { rule: "two_admins", requestReason: REASON },
      { rule: "two_admins", requestReason: REASON },
      { rule: "two_admins", requestReason: REASON },
      { rule: "two_admins", requestReason: REASON },
    ]);
  });

  it("emails the request to every Site admin and the Workspace's admins", async () => {
    await h.deps.background.idle();
    for (const to of ["owner@dw3.test", "a1@dw3.test", "a2@dw3.test", "wsadmin@dw3.test"]) {
      const mail = h.mailer.to(to).find((m) => m.subject.includes("asked to delete"));
      expect(mail?.subject, to).toContain("Team dw-x");
      expect(mail?.text).toContain(REASON);
    }
    expect(h.mailer.to("member@dw3.test")).toEqual([]);
  });

  it("Site owner only: Site admins can neither request nor approve; any Site admin cancels", async () => {
    expect(
      (await as.owner.put("/v1/site/settings", { workspaceDeletionRule: "owner_only" })).status,
    ).toBe(200);
    try {
      const refused = await request(as.a1, teamIds.z, "dw-z");
      expect(refused.status).toBe(403);
      expect(refused.json.message).toMatch(/only the Site owner/i);
      expect((await request(as.owner, teamIds.z, "dw-z")).status).toBe(201);
      expect((await as.a1.post(path(teamIds.z, "/approve"), { slug: "dw-z" })).status).toBe(403);
      expect((await as.a1.post(path(teamIds.z, "/deny"))).json.code).toBe("not_allowed");
      const approved = await as.owner.post(path(teamIds.z, "/approve"), { slug: "dw-z" });
      expect(approved.status, JSON.stringify(approved.json)).toBe(200);
      expect(approved.json.deletion).toMatchObject({
        state: "pending_deletion",
        rule: "owner_only",
        approval: { selfApproved: false, approvedBy: { id: ids.owner } },
      });
      // Cancel is never narrowed by the rule (§5.2).
      const cancelled = await as.a1.post(path(teamIds.z, "/cancel"), { reason: REASON });
      expect(cancelled.status, JSON.stringify(cancelled.json)).toBe(200);
      expect((await teamRow(teamIds.z))?.state).toBe("active");
    } finally {
      await as.owner.put("/v1/site/settings", { workspaceDeletionRule: "two_admins" });
    }
  });

  it("refuses the Registry team through the guard", async () => {
    const { rows } = await h.admin.query<{ id: string; slug: string }>(
      `SELECT id, slug FROM teams WHERE registry`,
    );
    const registry = rows[0];
    if (!registry) return;
    const res = await request(as.a1, registry.id, registry.slug);
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ code: "refused" });
    expect(res.json.message).toMatch(/Registry/);
  });
});

/** One row each of what an approval stops, in Workspace X. */
async function seedWork(teamId: string) {
  const db = h.deps.database.db;
  const userId = ids.member;
  await withTeam(db, teamId, async (tx) => {
    const thread = async () =>
      (
        await tx.execute<{ id: string }>(sql`
          INSERT INTO threads (team_id, owner_user_id, title) VALUES (${teamId}, ${userId}, 'w')
          RETURNING id`)
      ).rows[0]?.id as string;
    const run = async (status: string) => {
      const t = await thread();
      return (
        await tx.execute<{ id: string }>(sql`
          INSERT INTO runs (team_id, thread_id, trigger, status, started_at)
          VALUES (${teamId}, ${t}, 'user', ${status}, CASE WHEN ${status} = 'queued' THEN NULL ELSE now() END)
          RETURNING id`)
      ).rows[0] as { id: string };
    };
    await run("queued");
    const running = await run("running");
    await tx.execute(sql`
      INSERT INTO run_tokens (team_id, jti, run_id, sandbox_id, expires_at)
      VALUES (${teamId}, ${randomUUID()}, ${running.id}, ${randomUUID()}, now() + interval '1 hour')`);
    const waiting = await run("waiting_approval");
    const waitingThread = (
      await tx.execute<{ thread_id: string }>(sql`
        SELECT thread_id FROM runs WHERE team_id = ${teamId} AND id = ${waiting.id}`)
    ).rows[0]?.thread_id as string;
    await tx.execute(sql`
      INSERT INTO approvals (team_id, run_id, thread_id, user_id, connection_id, tool_call_id, tool,
                             input_canonical, risk, reasons, expires_at)
      VALUES (${teamId}, ${waiting.id}, ${waitingThread}, ${userId}, ${randomUUID()}, 'call-1', 'bash',
              '{"command":"true"}', 'write', '[]'::jsonb, now() + interval '1 hour')`);
    // A token of a run that already ended long ago is revoked already; one left live by a bug
    // (or a run the cancel missed) is revoked by the token step.
    await tx.execute(sql`
      INSERT INTO schedules (team_id, user_id, agent_id, prompt, recurrence, tz, active, next_due_at)
      VALUES (${teamId}, ${userId}, ${randomUUID()}, 'Daily', '{"kind":"daily","at":"08:00"}'::jsonb,
              'UTC', true, now() + interval '1 day')`);
    await tx.execute(sql`
      INSERT INTO schedules (team_id, user_id, agent_id, prompt, recurrence, tz, active, paused_by)
      VALUES (${teamId}, ${userId}, ${randomUUID()}, 'Paused by admin', '{"kind":"daily","at":"09:00"}'::jsonb,
              'UTC', false, 'team_admin')`);
    await tx.execute(sql`
      INSERT INTO team_invitations (team_id, email, role, invited_by, expires_at)
      VALUES (${teamId}, 'invitee@dw3.test', 'member', ${ids.wsadmin}, now() + interval '1 day')`);
    await tx.execute(sql`
      INSERT INTO egress_requests (team_id, domain, pattern, requested_by)
      VALUES (${teamId}, 'pypi.org', 'pypi.org', ${userId})`);
    await tx.execute(sql`
      INSERT INTO sandboxes (team_id, user_id, sandbox_id, state)
      VALUES (${teamId}, ${userId}, ${randomUUID()}, 'running')`);
  });
}

const passDeps = (now?: number) => ({
  db: h.deps.database.db,
  runs: h.deps.runs,
  hibernator: h.deps.teamHibernator,
  mailer: h.deps.mailer,
  publicUrl: h.deps.publicUrl,
  log: logger,
  ...(now === undefined ? {} : { now: () => now }),
});

const hibernated: string[] = [];
const sparesStopped: unknown[] = [];

describe("approval (ac-2, ac-4, ac-5)", () => {
  it("stops runs, schedules, sandboxes, run tokens, invitations, approvals and egress requests", async () => {
    await seedWork(teamIds.x);
    const lifecycle = {
      hibernate: async (target: { teamId: string; userId: string }) => {
        hibernated.push(`${target.teamId}/${target.userId}`);
        await h.admin.query(
          `UPDATE sandboxes SET state = 'hibernated' WHERE team_id = $1 AND user_id = $2`,
          [target.teamId, target.userId],
        );
        return true;
      },
    };
    h.deps.teamHibernator.set(lifecycle, {
      stopSpares: async (team) => {
        sparesStopped.push(team);
        return 1;
      },
    });
    // An active Workspace keeps its pre-started sandboxes (KOBE-1164).
    expect(await h.deps.teamHibernator.stopSpares(teamIds.x)).toBe(0);
    expect(sparesStopped).toEqual([]);
    const { rows: before } = await h.admin.query<{ v: string }>(
      `SELECT desired_version::text AS v FROM model_gateway_state`,
    );
    expect((await request(as.a1, teamIds.x, "dw-x")).status).toBe(201);
    const res = await as.a2.post(path(teamIds.x, "/approve"), { slug: "dw-x" });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json.deletion).toMatchObject({
      state: "pending_deletion",
      approval: { approvedBy: { id: ids.a2 }, selfApproved: false },
    });
    expect(res.json.effects).toMatchObject({
      failed: [],
      stopped: false,
      sandboxesLeft: 0,
      done: {
        runs: 3,
        schedules: 1,
        sandboxes: 1,
        spares: 1,
        invitations: 1,
        egress_requests: 1,
        runs_again: 0,
      },
    });
    expect(sparesStopped).toEqual([{ id: teamIds.x, slug: "dw-x" }]);
    const row = await teamRow(teamIds.x);
    const days = (deleteAfterOf(row) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThanOrEqual(30);

    const q = async (text: string) => (await h.admin.query(text, [teamIds.x])).rows;
    expect(await q(`SELECT status FROM runs WHERE team_id = $1 ORDER BY 1`)).toEqual([
      { status: "cancelled" },
      { status: "cancelled" },
      { status: "cancelled" },
    ]);
    expect(await q(`SELECT status FROM approvals WHERE team_id = $1`)).toEqual([
      { status: "expired" },
    ]);
    expect(
      await q(
        `SELECT count(*)::int AS n FROM run_tokens WHERE team_id = $1 AND revoked_at IS NULL`,
      ),
    ).toEqual([{ n: 0 }]);
    expect(
      await q(
        `SELECT active, paused_by, next_due_at FROM schedules WHERE team_id = $1 ORDER BY prompt`,
      ),
    ).toEqual([
      { active: false, paused_by: "workspace_deletion", next_due_at: null },
      { active: false, paused_by: "team_admin", next_due_at: null },
    ]);
    expect(await q(`SELECT count(*)::int AS n FROM team_invitations WHERE team_id = $1`)).toEqual([
      { n: 0 },
    ]);
    expect(await q(`SELECT status, decided_by FROM egress_requests WHERE team_id = $1`)).toEqual([
      { status: "denied", decided_by: ids.a2 },
    ]);
    expect(hibernated).toEqual([`${teamIds.x}/${ids.member}`]);
    // Review L3: the closed request is audited as the system's, with the cause.
    const decided = await h.admin.query<{ actor_kind: string; target: Record<string, unknown> }>(
      `SELECT actor_kind, target FROM audit_log
        WHERE team_id = $1 AND action = 'egress.request.decided'`,
      [teamIds.x],
    );
    expect(decided.rows).toEqual([
      {
        actor_kind: "system",
        target: expect.objectContaining({
          decision: "denied",
          cause: "workspace_deletion",
          pattern: "pypi.org",
        }),
      },
    ]);
    // The model sync was told in the approval's transaction (it drops the gateway team and keys).
    const { rows: after } = await h.admin.query<{ v: string }>(
      `SELECT desired_version::text AS v FROM model_gateway_state`,
    );
    expect(BigInt(after[0]?.v ?? 0)).toBeGreaterThan(BigInt(before[0]?.v ?? 0));
  });

  it("does it in §5.4's order, after the state changed, as the system", async () => {
    const actions = (
      await h.admin.query<{ action: string; actor_kind: string }>(
        `SELECT action, actor_kind FROM audit_log
          WHERE team_id = $1 AND seq > (
            SELECT max(seq) FROM audit_log
             WHERE team_id = $1 AND action = 'governance.workspace_deletion.requested')
          ORDER BY seq`,
        [teamIds.x],
      )
    ).rows;
    // Everything after the approval is the system's.
    expect(actions.slice(1).every((r) => r.actor_kind === "system")).toBe(true);
    const first = (a: string) => actions.findIndex((r) => r.action === a);
    expect(first("governance.workspace_deletion.approved")).toBe(0);
    expect(first("run.cancelled")).toBeGreaterThan(0);
    expect(first("schedule.deactivated")).toBeGreaterThan(first("run.cancelled"));
    expect(first("identity.team_invitation.revoked")).toBeGreaterThan(
      first("schedule.deactivated"),
    );
    const cancelled = await audit(teamIds.x, "run.cancelled");
    expect(cancelled.every((r) => r.target.reason === "workspace_deletion")).toBe(true);
    expect((await audit(teamIds.x, "schedule.deactivated"))[0]?.target).toMatchObject({
      by: "workspace_deletion",
    });
  });

  it("notices every member and emails them; admins get the approval email", async () => {
    await h.deps.background.idle();
    const { rows } = await h.admin.query<{ user_id: string; kind: string; actor_user_id: string }>(
      `SELECT user_id, kind, actor_user_id FROM notifications
        WHERE team_id = $1 AND kind LIKE 'team.deletion.%' ORDER BY user_id`,
      [teamIds.x],
    );
    expect(rows.map((r) => r.user_id).sort()).toEqual([ids.member, ids.wsadmin].sort());
    expect(rows.every((r) => r.kind === "team.deletion.scheduled")).toBe(true);
    expect(rows.every((r) => r.actor_user_id === ids.a2)).toBe(true);

    const notice = h.mailer.to("member@dw3.test").filter((m) => m.subject.includes("deleted on"));
    expect(notice).toHaveLength(1);
    expect(notice[0]?.text).toMatch(/Export my data/);
    expect(notice[0]?.text).toMatch(/account stays active/);
    for (const to of ["owner@dw3.test", "a1@dw3.test", "a2@dw3.test", "wsadmin@dw3.test"]) {
      const approved = h.mailer
        .to(to)
        .filter((m) => m.text.includes("approved deleting the Team dw-x"));
      expect(approved, to).toHaveLength(1);
    }
    // The Workspace admin gets the admins' approval email, not a second member notice.
    expect(
      h.mailer.to("wsadmin@dw3.test").filter((m) => m.text.includes("You get this as a member")),
    ).toEqual([]);

    // The member reads the notice in the bell, with the date (switched to the read-only Workspace).
    expect((await as.member.put("/v1/me/teams/active", { teamId: teamIds.x })).status).toBe(200);
    const bell = await as.member.get("/v1/notifications");
    expect(bell.status, JSON.stringify(bell.json)).toBe(200);
    expect(bell.json.notifications[0]).toMatchObject({
      kind: "team.deletion.scheduled",
      actor_name: "a2",
      delete_after: row(await teamRow(teamIds.x)),
    });
  });

  it("deactivates no account (ac-5)", async () => {
    const { rows } = await h.admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM users WHERE deactivated_at IS NOT NULL`,
    );
    expect(rows[0]?.n).toBe(0);
    const { rows: members } = await h.admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM team_members WHERE team_id = $1`,
      [teamIds.x],
    );
    expect(members[0]?.n).toBe(2);
  });
});

function row(team: Awaited<ReturnType<typeof teamRow>>): string {
  return new Date(deleteAfterOf(team)).toISOString();
}

describe("the grace period's pass (review L1, ac-4)", () => {
  it("cancels a run started in the window before the approval committed", async () => {
    const runId = await withTeam(h.deps.database.db, teamIds.x, async (tx) => {
      const t = (
        await tx.execute<{ id: string }>(sql`
          INSERT INTO threads (team_id, owner_user_id, title) VALUES (${teamIds.x}, ${ids.member}, 'late')
          RETURNING id`)
      ).rows[0]?.id as string;
      return (
        await tx.execute<{ id: string }>(sql`
          INSERT INTO runs (team_id, thread_id, trigger, status) VALUES (${teamIds.x}, ${t}, 'user', 'queued')
          RETURNING id`)
      ).rows[0]?.id as string;
    });
    const pass = await sweepDeletionNotices(passDeps());
    expect(pass.workspaces).toBe(1);
    const { rows } = await h.admin.query<{ status: string }>(
      `SELECT status FROM runs WHERE team_id = $1 AND id = $2`,
      [teamIds.x, runId],
    );
    expect(rows[0]?.status).toBe("cancelled");
  });

  it("reminds 7 days and 1 day before, once each", async () => {
    const deleteAfter = deleteAfterOf(await teamRow(teamIds.x));
    const kinds = async () =>
      (
        await h.admin.query<{ kind: string; n: number }>(
          `SELECT kind, count(*)::int AS n FROM notifications
            WHERE team_id = $1 AND kind LIKE 'team.deletion.%' GROUP BY kind ORDER BY kind`,
          [teamIds.x],
        )
      ).rows;
    expect((await sweepDeletionNotices(passDeps(deleteAfter - 8 * 86_400_000))).noticed).toBe(0);
    expect((await sweepDeletionNotices(passDeps(deleteAfter - 6 * 86_400_000))).noticed).toBe(2);
    expect((await sweepDeletionNotices(passDeps(deleteAfter - 5 * 86_400_000))).noticed).toBe(0);
    expect((await sweepDeletionNotices(passDeps(deleteAfter - 12 * 3_600_000))).noticed).toBe(2);
    expect(await kinds()).toEqual([
      { kind: "team.deletion.reminder_day", n: 2 },
      { kind: "team.deletion.reminder_week", n: 2 },
      { kind: "team.deletion.scheduled", n: 2 },
    ]);
    const subjects = h.mailer.to("wsadmin@dw3.test").map((m) => m.subject);
    expect(subjects.some((s) => s.includes("in 7 days"))).toBe(true);
    expect(subjects.some((s) => s.includes("tomorrow"))).toBe(true);
  });
});

describe("cancel (ac-3)", () => {
  it("restores the Workspace, resumes its schedules and asks the model sync for its keys", async () => {
    expect((await as.a1.post(path(teamIds.x, "/cancel"), {})).status).toBe(400);
    const { rows: before } = await h.admin.query<{ v: string }>(
      `SELECT desired_version::text AS v FROM model_gateway_state`,
    );
    const res = await as.a1.post(path(teamIds.x, "/cancel"), { reason: REASON });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json.deletion).toMatchObject({ state: "active", request: null, approval: null });
    expect(res.json.effects).toMatchObject({ schedulesResumed: 1, noticesRemoved: 6, failed: [] });
    const { rows } = await h.admin.query<{
      active: boolean;
      paused_by: string | null;
      due: boolean;
    }>(
      `SELECT active, paused_by, next_due_at IS NOT NULL AS due FROM schedules
        WHERE team_id = $1 ORDER BY prompt`,
      [teamIds.x],
    );
    expect(rows).toEqual([
      { active: true, paused_by: null, due: true },
      // An admin's pause is not the deletion's: it stays.
      { active: false, paused_by: "team_admin", due: false },
    ]);
    // Invitations stay revoked.
    const { rows: invites } = await h.admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM team_invitations WHERE team_id = $1`,
      [teamIds.x],
    );
    expect(invites[0]?.n).toBe(0);
    const { rows: after } = await h.admin.query<{ v: string }>(
      `SELECT desired_version::text AS v FROM model_gateway_state`,
    );
    expect(BigInt(after[0]?.v ?? 0)).toBeGreaterThan(BigInt(before[0]?.v ?? 0));
    expect(
      (await audit(teamIds.x, "governance.workspace_deletion.cancelled")).at(-1)?.target,
    ).toEqual({ rule: "two_admins", cancelReason: REASON, requestReason: REASON });
    expect((await audit(teamIds.x, "schedule.activated"))[0]?.target).toMatchObject({
      by: "workspace_deletion",
    });
    await h.deps.background.idle();
    const mail = h.mailer.to("wsadmin@dw3.test").find((m) => m.subject.includes("was cancelled"));
    expect(mail?.text).toContain(REASON);
  });

  it("refuses a cancel of a Workspace that is not pending", async () => {
    expect((await as.a1.post(path(teamIds.x, "/cancel"), { reason: REASON })).json.code).toBe(
      "not_pending",
    );
  });

  it("a cancel whose clean-up never ran is finished by the pass (review M1, L2)", async () => {
    const db = h.deps.database.db;
    // An owner who leaves during the grace period never gets a schedule back (L2).
    ids.leaver = await h.createUser("leaver@dw3.test");
    await h.admin.query(
      `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member')`,
      [teamIds.x, ids.leaver],
    );
    await h.admin.query(
      `INSERT INTO schedules (team_id, user_id, agent_id, prompt, recurrence, tz, active, next_due_at)
       VALUES ($1, $2, $3, 'Leaver', '{"kind":"daily","at":"07:00"}'::jsonb, 'UTC', true, now() + interval '1 day')`,
      [teamIds.x, ids.leaver, randomUUID()],
    );
    expect((await request(as.a1, teamIds.x, "dw-x")).status).toBe(201);
    expect((await as.a2.post(path(teamIds.x, "/approve"), { slug: "dw-x" })).status).toBe(200);
    await h.deps.background.idle();
    await h.admin.query(`UPDATE users SET deactivated_at = now() WHERE id = $1`, [ids.leaver]);
    // The cancel commits, then the process stops before its clean-up (store only, no effects).
    const cancelled = await cancelDeletion(db, {
      teamId: teamIds.x,
      by: String(ids.a1),
      reason: REASON,
    });
    expect(cancelled.ok).toBe(true);
    const leftovers = async () =>
      (
        await h.admin.query<{ schedules: number; notices: number }>(
          `SELECT (SELECT count(*)::int FROM schedules
                    WHERE team_id = $1 AND paused_by = 'workspace_deletion') AS schedules,
                  (SELECT count(*)::int FROM notifications
                    WHERE team_id = $1 AND kind LIKE 'team.deletion.%') AS notices`,
          [teamIds.x],
        )
      ).rows[0];
    expect(await leftovers()).toEqual({ schedules: 2, notices: 3 });

    const pass = await sweepDeletionNotices(passDeps());
    expect(pass.repaired).toBe(1);
    expect(await leftovers()).toEqual({ schedules: 0, notices: 0 });
    const { rows } = await h.admin.query<{
      prompt: string;
      active: boolean;
      paused_by: string | null;
    }>(`SELECT prompt, active, paused_by FROM schedules WHERE team_id = $1 ORDER BY prompt`, [
      teamIds.x,
    ]);
    expect(rows).toEqual([
      { prompt: "Daily", active: true, paused_by: null },
      { prompt: "Leaver", active: false, paused_by: "deactivation" },
      { prompt: "Paused by admin", active: false, paused_by: "team_admin" },
    ]);
    // Nothing left to repair on the next pass.
    expect((await sweepDeletionNotices(passDeps())).repaired).toBe(0);
  });

  it("one Workspace's failed clean-up does not stop the others (review R1)", async () => {
    const seen: string[] = [];
    const repaired = await repairCancels(passDeps(), ["broken", "fine"], async (_d, teamId) => {
      seen.push(teamId);
      if (teamId === "broken") throw new Error("database went away");
      return { schedulesResumed: 0, noticesRemoved: 0, failed: [] };
    });
    expect(seen).toEqual(["broken", "fine"]);
    expect(repaired).toBe(1);
  });

  it("a re-approval notices and mails every member again, even over old notices (M1, L5)", async () => {
    const db = h.deps.database.db;
    const memberMails = () =>
      h.mailer.to("member@dw3.test").filter((m) => m.subject.includes("will be deleted on")).length;
    expect((await request(as.a1, teamIds.x, "dw-x")).status).toBe(201);
    expect((await as.a2.post(path(teamIds.x, "/approve"), { slug: "dw-x" })).status).toBe(200);
    await h.deps.background.idle();
    // Cancelled with its notices left behind, then approved again.
    expect(
      (await cancelDeletion(db, { teamId: teamIds.x, by: String(ids.a1), reason: REASON })).ok,
    ).toBe(true);
    const before = memberMails();
    expect((await request(as.a1, teamIds.x, "dw-x")).status).toBe(201);
    expect((await as.a2.post(path(teamIds.x, "/approve"), { slug: "dw-x" })).status).toBe(200);
    await h.deps.background.idle();
    expect(memberMails()).toBe(before + 1);
    const { rows } = await h.admin.query<{ n: number; fresh: number }>(
      `SELECT count(*)::int AS n,
              count(*) FILTER (WHERE n.created_at >= t.deletion_approved_at)::int AS fresh
         FROM notifications n JOIN teams t ON t.id = n.team_id
        WHERE n.team_id = $1 AND n.kind = 'team.deletion.scheduled'`,
      [teamIds.x],
    );
    expect(rows[0]).toEqual({ n: 2, fresh: 2 });

    // L5: when the pass writes the approval's notices (not the route), admins still get only the
    // admins' email.
    await h.admin.query(
      `DELETE FROM notifications WHERE team_id = $1 AND kind LIKE 'team.deletion.%'`,
      [teamIds.x],
    );
    const adminMemberMails = () =>
      h.mailer.to("wsadmin@dw3.test").filter((m) => m.text.includes("You get this as a member"))
        .length;
    const adminBefore = adminMemberMails();
    const memberBefore = memberMails();
    expect((await sweepDeletionNotices(passDeps())).noticed).toBe(2);
    expect(adminMemberMails()).toBe(adminBefore);
    expect(memberMails()).toBe(memberBefore + 1);
    // Back to active for the next test, the normal way.
    expect((await as.a1.post(path(teamIds.x, "/cancel"), { reason: REASON })).status).toBe(200);
  });

  it("a hold during the grace period blocks the move to deleting until a new confirmation", async () => {
    expect((await request(as.a1, teamIds.x, "dw-x")).status).toBe(201);
    expect((await as.a2.post(path(teamIds.x, "/approve"), { slug: "dw-x" })).status).toBe(200);
    const placed = await as.a1.post("/v1/site/legal-hold", { teamId: teamIds.x, reason: REASON });
    expect(placed.status, JSON.stringify(placed.json)).toBe(201);
    const holdId = placed.json.hold.id as string;
    expect((await as.a2.post(`/v1/site/legal-hold/${holdId}/approve`)).status).toBe(200);

    const held = await as.a1.post(path(teamIds.x, "/confirm"));
    expect(held.status).toBe(409);
    expect(held.json.code).toBe("legal_hold");

    expect(
      (await as.a1.post(`/v1/site/legal-hold/${holdId}/release`, { reason: REASON })).status,
    ).toBe(200);
    expect((await as.a2.post(`/v1/site/legal-hold/${holdId}/release/approve`)).status).toBe(200);

    // The grace period is over (moved back by the database owner: no API shortens it).
    await h.admin.query(`ALTER TABLE teams DISABLE TRIGGER teams_deletion_guard`);
    try {
      await h.admin.query(
        `UPDATE teams SET delete_after = now() - interval '1 minute' WHERE id = $1`,
        [teamIds.x],
      );
    } finally {
      await h.admin.query(`ALTER TABLE teams ENABLE TRIGGER teams_deletion_guard`);
    }
    const start = () =>
      h.deps.database.db.execute(sql`UPDATE teams SET state = 'deleting' WHERE id = ${teamIds.x}`);
    await expect(start()).rejects.toThrow();
    const refused = await start().catch((err: unknown) => err as { cause?: { message?: string } });
    expect(String((refused as { cause?: { message?: string } }).cause?.message)).toMatch(
      /confirm it again/,
    );

    // A plain member is refused by permission; a Site admin the rule allows confirms.
    expect((await as.member.post(path(teamIds.x, "/confirm"))).status).toBe(403);
    const confirmed = await as.a1.post(path(teamIds.x, "/confirm"));
    expect(confirmed.status, JSON.stringify(confirmed.json)).toBe(200);
    expect(confirmed.json.deletion.approval.confirmedBy).toMatchObject({ id: ids.a1 });
    expect(
      (await audit(teamIds.x, "governance.workspace_deletion.resumed")).at(-1)?.target,
    ).toEqual({ confirmed: true });
    await start();
    expect((await teamRow(teamIds.x))?.state).toBe("deleting");
    // Once deleting, cancel is no longer possible.
    expect((await as.a1.post(path(teamIds.x, "/cancel"), { reason: REASON })).json.code).toBe(
      "not_pending",
    );
  });
});

describe("concurrent approvals (L5)", () => {
  it("serialise instead of deadlocking", async () => {
    expect((await request(as.a1, teamIds.y, "dw-y")).status).toBe(201);
    expect((await request(as.a1, teamIds.z, "dw-z")).status).toBe(201);
    const [y, z] = await Promise.all([
      as.a2.post(path(teamIds.y, "/approve"), { slug: "dw-y" }),
      as.a2.post(path(teamIds.z, "/approve"), { slug: "dw-z" }),
    ]);
    // P stays active, so both may go; neither answers 500 or `busy`.
    expect([y.status, z.status]).toEqual([200, 200]);
    // The last active Workspace (P) can no longer be requested: the guard refuses it.
    const last = await request(as.a1, teamIds.p, "dw-p");
    expect(last.status).toBe(409);
    expect(last.json.message).toMatch(/last workspace/);
    expect((await as.a1.get(path(teamIds.p))).json.deletion.blockers).toEqual(["last_workspace"]);
  });
});
