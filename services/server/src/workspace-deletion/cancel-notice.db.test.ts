import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runWithAuditContext } from "../audit/context.js";
import { logger } from "../logger.js";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";
import { sweepDeletionNotices } from "./job.js";
import { cancelDeletion } from "./store.js";

/**
 * KOBE-862 (spec delete-workspace §5.4, §5.15): a Site admin's cancel of an approved deletion
 * tells every member, once, in the bell and by email, through the deletion notices' channel. A
 * request withdrawn or denied before any approval tells members nothing.
 */
let h: Harness;
let as: { a1: TestBrowser; a2: TestBrowser; member: TestBrowser };
const ids: Record<string, string> = {};
let teamId = "";

const REASON = "The project ended and the data is archived elsewhere.";
const CANCEL_REASON = "The team found it still needs the workspace for audits.";
const KIND = "team.deletion_cancelled";
const path = (step = "") => `/v1/site/teams/${teamId}/deletion${step}`;
const ACTIVE_AGAIN = "it is active again";

const passDeps = () => ({
  db: h.deps.database.db,
  runs: h.deps.runs,
  hibernator: h.deps.teamHibernator,
  mailer: h.deps.mailer,
  publicUrl: h.deps.publicUrl,
  log: logger,
});

async function cancelNotices() {
  const { rows } = await h.admin.query<{ user_id: string; actor_user_id: string }>(
    `SELECT user_id, actor_user_id FROM notifications
      WHERE team_id = $1 AND kind = $2 ORDER BY user_id, created_at`,
    [teamId, KIND],
  );
  return rows;
}

/** Member emails about the cancel (not the admins' email, which carries the reason). */
const memberMails = (to: string) => h.mailer.to(to).filter((m) => m.subject.includes(ACTIVE_AGAIN));

async function requestAndApprove() {
  const asked = await as.a1.post(path(), { reason: REASON, slug: "cn-x" });
  expect(asked.status, JSON.stringify(asked.json)).toBe(201);
  const approved = await as.a2.post(path("/approve"), { slug: "cn-x" });
  expect(approved.status, JSON.stringify(approved.json)).toBe(200);
  await h.deps.background.idle();
}

beforeAll(async () => {
  h = await openHarness();
  ids.owner = await h.createUser("owner@cn.test", "owner");
  ids.a1 = await h.createUser("a1@cn.test", "admin");
  ids.a2 = await h.createUser("a2@cn.test", "admin");
  ids.member = await h.createUser("member@cn.test");
  ids.member2 = await h.createUser("member2@cn.test");
  ids.gone = await h.createUser("gone@cn.test");
  ids.wsadmin = await h.createUser("wsadmin@cn.test");
  const owner = await h.signIn("owner@cn.test");
  as = {
    a1: await h.signIn("a1@cn.test"),
    a2: await h.signIn("a2@cn.test"),
    member: await h.signIn("member@cn.test"),
  };
  const create = async (slug: string) => {
    const res = await owner.post("/v1/site/teams", {
      slug,
      name: `Team ${slug}`,
      adminUserId: ids.wsadmin,
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return res.json.team.id as string;
  };
  teamId = await create("cn-x");
  // A second active Workspace, so cn-x is not the last one.
  await create("cn-y");
  for (const u of [ids.member, ids.member2, ids.gone]) {
    await h.admin.query(
      `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member')`,
      [teamId, u],
    );
  }
  // A deactivated member gets nothing.
  await h.admin.query(`UPDATE users SET deactivated_at = now() WHERE id = $1`, [ids.gone]);
}, 120_000);

afterAll(() => h?.close());

describe("withdraw and deny of a request never approved (ac-2)", () => {
  it("tell members nothing", async () => {
    const sentBefore = h.mailer.sent.length;
    expect((await as.a1.post(path(), { reason: REASON, slug: "cn-x" })).status).toBe(201);
    expect((await as.a1.post(path("/withdraw"))).status).toBe(200);
    expect((await as.a1.post(path(), { reason: REASON, slug: "cn-x" })).status).toBe(201);
    expect((await as.a2.post(path("/deny"))).status).toBe(200);
    await h.deps.background.idle();
    // A cancel is refused too: nothing was approved.
    expect((await as.a1.post(path("/cancel"), { reason: CANCEL_REASON })).json.code).toBe(
      "not_pending",
    );
    await sweepDeletionNotices(passDeps());
    expect(await cancelNotices()).toEqual([]);
    const memberSent = h.mailer.sent
      .slice(sentBefore)
      .filter((m) => ["member@cn.test", "member2@cn.test"].includes(m.to));
    expect(memberSent).toEqual([]);
  });
});

describe("cancel of an approved deletion (ac-1)", () => {
  it("notices every active member once and emails them", async () => {
    await requestAndApprove();
    const res = await as.a1.post(path("/cancel"), { reason: CANCEL_REASON });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json.effects).toMatchObject({ failed: [] });
    await h.deps.background.idle();

    const rows = await cancelNotices();
    expect(rows.map((r) => r.user_id).sort()).toEqual(
      [ids.member, ids.member2, ids.wsadmin].sort(),
    );
    expect(rows.every((r) => r.actor_user_id === ids.a1)).toBe(true);

    for (const to of ["member@cn.test", "member2@cn.test"]) {
      const mails = memberMails(to);
      expect(mails, to).toHaveLength(1);
      expect(mails[0]?.subject).toContain("The deletion of the Team cn-x workspace was cancelled");
      expect(mails[0]?.text).toContain(ACTIVE_AGAIN);
      // Members get the news, not the admins' reason.
      expect(mails[0]?.text).not.toContain(CANCEL_REASON);
    }
    expect(h.mailer.to("gone@cn.test")).toEqual([]);
    // The Workspace admin gets the admins' cancel email instead of a second one.
    expect(memberMails("wsadmin@cn.test")).toEqual([]);
    expect(
      h.mailer.to("wsadmin@cn.test").filter((m) => m.text.includes(CANCEL_REASON)),
    ).toHaveLength(1);

    // The bell shows it in the active Workspace, naming who cancelled.
    expect((await as.member.put("/v1/me/teams/active", { teamId })).status).toBe(200);
    const bell = await as.member.get("/v1/notifications");
    expect(bell.status, JSON.stringify(bell.json)).toBe(200);
    expect(bell.json.notifications[0]).toMatchObject({ kind: KIND, actor_name: "a1" });
    expect(bell.json.notifications[0].delete_after).toBeUndefined();
    // The approval's notice is gone with the deletion.
    expect(
      (bell.json.notifications as { kind: string }[]).filter((n) =>
        n.kind.startsWith("team.deletion."),
      ),
    ).toEqual([]);
  });

  it("a later pass or a repeated clean-up writes and sends nothing more", async () => {
    const sent = h.mailer.sent.length;
    const pass = await sweepDeletionNotices(passDeps());
    expect(pass.repaired).toBe(0);
    await h.deps.background.idle();
    expect(await cancelNotices()).toHaveLength(3);
    expect(h.mailer.sent.length).toBe(sent);
  });

  it("tells members who saw the banner even if the approval's notices were never written (L1)", async () => {
    await requestAndApprove();
    // The approval's background notices failed (or had not run yet) when the cancel came.
    await h.admin.query(
      `DELETE FROM notifications WHERE team_id = $1 AND kind LIKE 'team.deletion.%'`,
      [teamId],
    );
    const count = () => ["member@cn.test", "member2@cn.test"].map((to) => memberMails(to).length);
    const [member, member2] = count();
    // Sent in address order ("member2@" sorts first): its refusal does not stop the other. The
    // failure is aimed at member2's address: the admins' cancel email is sent by a second
    // background task that can run first and would take a plain `failNext` (KOBE-945).
    h.mailer.failNextTo("member2@cn.test", new Error("mailbox unavailable"));
    expect((await as.a2.post(path("/cancel"), { reason: CANCEL_REASON })).status).toBe(200);
    await h.deps.background.idle();
    const fresh = (await cancelNotices()).filter((r) => r.actor_user_id === ids.a2);
    expect(fresh.map((r) => r.user_id).sort()).toEqual(
      [ids.member, ids.member2, ids.wsadmin].sort(),
    );
    // member2's send was tried and refused, and member's still went.
    expect(h.mailer.pendingTargetedFailures).toBe(0);
    expect(count()).toEqual([(member ?? 0) + 1, member2]);
  });

  it("a cancel whose route stopped: its notices name the canceller, the pass mails nobody (L2, L3)", async () => {
    await requestAndApprove();
    const before = (await cancelNotices()).length;
    // The cancel commits, then the process stops before its clean-up and emails (store only).
    const cancelled = await runWithAuditContext(
      { actor: { kind: "user", id: ids.a1 as string }, ip: null, userAgent: null },
      () =>
        cancelDeletion(h.deps.database.db, { teamId, by: ids.a1 as string, reason: CANCEL_REASON }),
    );
    expect(cancelled.ok).toBe(true);
    // Written by the cancel itself, naming who cancelled (a1; a2 approved): a1's first cancel
    // above wrote three, this one three more.
    const byA1 = async () =>
      (await cancelNotices()).filter((r) => r.actor_user_id === ids.a1).length;
    expect(await byA1()).toBe(6);
    expect((await cancelNotices()).length - before).toBe(3);
    expect(cancelled.ok && cancelled.noticed).toEqual([
      "member2@cn.test",
      "member@cn.test",
      "wsadmin@cn.test",
    ]);

    // The pass finishes the clean-up but writes and sends nothing: no admin gets a second email.
    const sent = h.mailer.sent.length;
    expect((await sweepDeletionNotices(passDeps())).repaired).toBe(1);
    await h.deps.background.idle();
    expect(h.mailer.sent.length).toBe(sent);
    expect((await cancelNotices()).length - before).toBe(3);
    expect(await byA1()).toBe(6);
  });

  it("each cancel of a new approval notices again", async () => {
    await requestAndApprove();
    expect((await as.a2.post(path("/cancel"), { reason: CANCEL_REASON })).status).toBe(200);
    await h.deps.background.idle();
    // Four cancels in this file, one notice each.
    const mine = (await cancelNotices()).filter((r) => r.user_id === ids.member);
    expect(mine).toHaveLength(4);
  });
});
