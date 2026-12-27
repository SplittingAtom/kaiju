import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql, teamMembers, withTeam } from "@kaiju/db";
import { runWithAuditContext } from "../audit/context.js";
import { createTeamWithAdmin } from "../teams/members.js";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";
import { SITE_ATTENTION_KINDS, TEAM_ATTENTION_KINDS, tally } from "./queues.js";
import { SITE_QUEUES, siteAttention } from "./site.js";
import { TEAM_QUEUES, teamAttention } from "./team.js";
import { recordTeamReconcile, TEAM_RECONCILE_KEY } from "./reconcile-state.js";

/**
 * KOBE-850 (AO-1): the console homes' "Needs your attention" endpoints. Counts per queue the
 * caller may act on, never another team's rows (RLS), 403 for a caller who may act on none.
 */
const TEAM_URL = "/v1/team/attention";
const SITE_URL = "/v1/site/attention";

let h: Harness;
const ids = { owner: "", sam: "", alice: "", bob: "", carol: "", dave: "", rita: "" };
let as: Record<keyof typeof ids, TestBrowser>;
let finance = "";
let marketing = "";
const threeDaysAgo = new Date(Date.now() - 3 * 86_400_000);

interface Queue {
  kind: string;
  category: string;
  count: number | null;
  oldestAt: string | null;
  href: string | null;
  error?: true;
}

const asUser = <T>(userId: string, fn: () => Promise<T>) =>
  runWithAuditContext({ actor: { kind: "user", id: userId }, ip: null, userAgent: null }, fn);

async function queues(who: TestBrowser, url: string): Promise<Queue[]> {
  const res = await who.get(url);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return (res.json as { queues: Queue[] }).queues;
}

const byKind = (qs: Queue[], kind: string) => qs.find((q) => q.kind === kind);

async function egressRequest(team: string, by: string, scope: "team" | "site", at: Date) {
  const host = `h${Math.random().toString(36).slice(2, 10)}.example.com`;
  await h.admin.query(
    `INSERT INTO egress_requests (team_id, domain, pattern, requested_by, scope, created_at)
     VALUES ($1, $2, $2, $3, $4, $5)`,
    [team, host, by, scope, at],
  );
}

beforeAll(async () => {
  h = await openHarness();
  ids.owner = await h.createUser("owner@att.test", "owner");
  ids.sam = await h.createUser("sam@att.test", "admin");
  ids.alice = await h.createUser("alice@att.test");
  ids.bob = await h.createUser("bob@att.test");
  ids.carol = await h.createUser("carol@att.test");
  ids.dave = await h.createUser("dave@att.test");
  ids.rita = await h.createUser("rita@att.test");
  const db = h.deps.database.db;
  finance = (
    await asUser(ids.alice, () =>
      createTeamWithAdmin(db, { slug: "finance", name: "Finance" }, ids.alice),
    )
  ).id;
  marketing = (
    await asUser(ids.dave, () =>
      createTeamWithAdmin(db, { slug: "marketing", name: "Marketing" }, ids.dave),
    )
  ).id;
  await withTeam(db, finance, (tx) =>
    tx.insert(teamMembers).values([
      { teamId: finance, userId: ids.bob, role: "member" },
      { teamId: finance, userId: ids.carol, role: "member" },
    ]),
  );
  // Carol is a Workspace memory steward; Rita a Skill reviewer (site grant).
  await h.admin.query(
    `INSERT INTO memory_stewards (team_id, user_id, granted_by) VALUES ($1, $2, $3)`,
    [finance, ids.carol, ids.alice],
  );
  await h.admin.query(
    `INSERT INTO site_grants (user_id, "grant", granted_by) VALUES ($1, 'skill_reviewer', $2)`,
    [ids.rita, ids.owner],
  );

  // Finance: two team-scope access requests (one three days old), one site-scope request.
  await egressRequest(finance, ids.bob, "team", threeDaysAgo);
  await egressRequest(finance, ids.carol, "team", new Date());
  await egressRequest(finance, ids.bob, "site", new Date());
  // Marketing: one site-scope request, none for its own admin.
  await egressRequest(marketing, ids.dave, "site", threeDaysAgo);
  // Finance: a pending Workspace memory proposal and an expired one (not counted).
  await h.admin.query(
    `INSERT INTO memory_proposals (team_id, source, statement, kind, proposer_id, expires_at)
     VALUES ($1, 'candidate', 'We close the books on the 5th.', 'fact', $2, now() + interval '7 days'),
            ($1, 'candidate', 'Old one.', 'fact', $2, now() - interval '1 day')`,
    [finance, ids.bob],
  );
  // Finance: its team budget passed the warning this month. The alert's verify trigger needs
  // real spend (kept by run_usage only), so the row goes in with triggers off.
  const month = `${new Date().toISOString().slice(0, 8)}01`;
  await h.admin.query("SET session_replication_role = replica");
  await h.admin.query(
    `INSERT INTO budget_alerts (team_id, scope, period, period_start, threshold, unit,
                                limit_amount, spent_amount)
     VALUES ($1, 'team', 'month', $2::date, 80, 'usd', 100, 85)`,
    [finance, month],
  );
  await h.admin.query("SET session_replication_role = DEFAULT");
  // A pending break-glass request for Finance and a failed team namespace reconcile.
  // Two-person requests: the Owner asks for break-glass, Sam (a second admin) places a hold.
  await h.admin.query(
    `INSERT INTO break_glass_grants (team_id, admin_id, reason) VALUES ($1, $2, 'Audit request')`,
    [finance, ids.owner],
  );
  // A lapsed, unswept request (the insert trigger sets the expiry, so triggers are off here).
  await h.admin.query("SET session_replication_role = replica");
  await h.admin.query(
    `INSERT INTO break_glass_grants (team_id, admin_id, reason, request_expires_at)
     VALUES ($1, $2, 'Lapsed request', now() - interval '1 minute')`,
    [finance, ids.owner],
  );
  await h.admin.query("SET session_replication_role = DEFAULT");
  await h.admin.query(
    `INSERT INTO legal_holds (team_id, reason, placed_by) VALUES ($1, 'Litigation', $2)`,
    [finance, ids.sam],
  );
  await recordTeamReconcile(db, { namespaces: 2, failed: 1 }, 300);

  as = {
    owner: await h.signIn("owner@att.test"),
    sam: await h.signIn("sam@att.test"),
    alice: await h.signIn("alice@att.test"),
    bob: await h.signIn("bob@att.test"),
    carol: await h.signIn("carol@att.test"),
    dave: await h.signIn("dave@att.test"),
    rita: await h.signIn("rita@att.test"),
  };
  for (const [who, team] of [
    ["alice", finance],
    ["bob", finance],
    ["carol", finance],
    ["dave", marketing],
  ] as const) {
    expect((await as[who].put("/v1/me/teams/active", { teamId: team })).status).toBe(200);
    as[who].team = team;
  }
}, 120_000);
afterAll(() => h.close());

describe("GET /v1/team/attention", () => {
  it("refuses a member who may act on no queue", async () => {
    expect((await as.bob.get(TEAM_URL)).status).toBe(403);
  });

  it("gives a Team admin every Workspace queue, counted with the oldest item's age", async () => {
    const qs = await queues(as.alice, TEAM_URL);
    expect(qs.map((q) => q.kind)).toEqual([...TEAM_ATTENTION_KINDS]);
    expect(byKind(qs, "egress_requests")).toEqual({
      kind: "egress_requests",
      category: "approval",
      count: 2,
      oldestAt: threeDaysAgo.toISOString(),
      href: "/admin/team/egress",
    });
    expect(byKind(qs, "memory_proposals")).toMatchObject({
      count: 1,
      href: "/admin/team/memory?tab=proposals",
    });
    expect(byKind(qs, "budgets_over_warning")).toMatchObject({ category: "attention", count: 1 });
    expect(byKind(qs, "skill_reviews")).toEqual({
      kind: "skill_reviews",
      category: "approval",
      count: 0,
      oldestAt: null,
      href: "/admin/team/skill-review",
    });
  });

  it("never counts another team's rows: a Team admin of Marketing sees none of Finance's", async () => {
    const qs = await queues(as.dave, TEAM_URL);
    // Marketing's own site-scope request is the site admins' queue, not its team admin's.
    expect(byKind(qs, "egress_requests")).toMatchObject({ count: 0, oldestAt: null });
    expect(byKind(qs, "memory_proposals")).toMatchObject({ count: 0 });
    expect(byKind(qs, "budgets_over_warning")).toMatchObject({ count: 0 });
  });

  it("gives a Workspace memory steward only the memory proposals queue", async () => {
    const qs = await queues(as.carol, TEAM_URL);
    expect(qs.map((q) => q.kind)).toEqual(["memory_proposals"]);
    expect(qs[0]?.count).toBe(1);
  });

  it("needs an active team", async () => {
    expect((await as.owner.get(TEAM_URL)).status).toBe(409);
  });
});

describe("GET /v1/site/attention", () => {
  it("refuses a user with no site role or grant", async () => {
    expect((await as.bob.get(SITE_URL)).status).toBe(403);
    expect((await as.alice.get(SITE_URL)).status).toBe(403);
  });

  it("gives a Site admin every Site queue, summing site-scope requests across teams", async () => {
    const qs = await queues(as.owner, SITE_URL);
    expect(qs.map((q) => q.kind)).toEqual([...SITE_ATTENTION_KINDS]);
    expect(byKind(qs, "egress_requests")).toMatchObject({
      count: 2,
      oldestAt: threeDaysAgo.toISOString(),
      href: "/admin/site/egress",
    });
    // The Owner's own break-glass request is the other admin's to approve (D10); Sam's hold is
    // the Owner's (D18). The lapsed request counts for nobody.
    expect(byKind(qs, "break_glass_requests")).toMatchObject({
      count: 0,
      href: "/admin/site/break-glass",
    });
    expect(byKind(qs, "legal_hold_requests")).toMatchObject({ count: 1 });
    expect(byKind(qs, "team_reconcile_failed")).toMatchObject({
      category: "attention",
      count: 1,
      href: null,
    });
    expect(byKind(qs, "registry_reviews")).toMatchObject({ count: 0, oldestAt: null });
  });

  it("counts for the second admin only what the second admin can approve", async () => {
    const qs = await queues(as.sam, SITE_URL);
    expect(byKind(qs, "break_glass_requests")).toMatchObject({ count: 1 });
    expect(byKind(qs, "legal_hold_requests")).toMatchObject({ count: 0 });
  });

  it("counts a sole admin's own requests: D10 lets them approve alone", async () => {
    const who = { userId: ids.owner, siteRole: "owner" as const, grants: [] };
    await h.admin.query(`UPDATE users SET deactivated_at = now() WHERE id = $1`, [ids.sam]);
    try {
      const qs = await siteAttention(h.deps.database.db, who, { onError: () => undefined });
      expect(byKind(qs as Queue[], "break_glass_requests")).toMatchObject({ count: 1 });
      // Sam's hold stays countable: Sam is not the person held.
      expect(byKind(qs as Queue[], "legal_hold_requests")).toMatchObject({ count: 1 });
    } finally {
      await h.admin.query(`UPDATE users SET deactivated_at = NULL WHERE id = $1`, [ids.sam]);
    }
  });

  it("gives a Skill reviewer only the Registry queue", async () => {
    const qs = await queues(as.rita, SITE_URL);
    expect(qs.map((q) => q.kind)).toEqual(["registry_reviews"]);
  });

  // KOBE-1026: connector prompts waiting for a Site admin (proposed, or drifted from an approval).
  it("counts connector prompts awaiting review, none when all are approved or rejected", async () => {
    const owner = { userId: ids.owner, siteRole: "owner" as const, grants: [] };
    const count = async () =>
      byKind(
        (await siteAttention(h.deps.database.db, owner, { onError: () => undefined })) as Queue[],
        "connector_prompts_review",
      );
    const hash = "a".repeat(64);
    const def = JSON.stringify({ name: "p", arguments: [] });
    const { rows } = await h.admin.query(
      `INSERT INTO connectors (name, url, auth_kind) VALUES ('prompts-attn', 'https://mcp.example.test/mcp', 'api_key') RETURNING id`,
    );
    const cid = (rows[0] as { id: string }).id;
    const add = (name: string, state: string, proposed: boolean) =>
      h.admin.query(
        `INSERT INTO connector_prompts (connector_id, name, definition, pinned_hash, state, proposed, reviewed_at)
         VALUES ($1, $2, $3::jsonb, $4, $5, $6::jsonb, $7)`,
        [
          cid,
          name,
          def,
          hash,
          state,
          proposed ? JSON.stringify({ definition: JSON.parse(def), hash }) : null,
          state === "proposed" ? null : new Date(),
        ],
      );
    try {
      await add("ok", "approved", false);
      await add("no", "rejected", false);
      expect(await count()).toMatchObject({ count: 0, oldestAt: null });
      await add("new", "proposed", false);
      await add("changed", "drifted", true);
      expect(await count()).toMatchObject({
        category: "approval",
        count: 2,
        href: "/admin/site/connectors",
      });
    } finally {
      await h.admin.query(`DELETE FROM connectors WHERE id = $1`, [cid]);
    }
  });

  // KOBE-1122 (RS-4): connector resource templates new, or changed since a Site admin approved
  // them; one a Site admin turned off waits for nobody.
  it("counts connector resource templates awaiting review", async () => {
    const owner = { userId: ids.owner, siteRole: "owner" as const, grants: [] };
    const count = async () =>
      byKind(
        (await siteAttention(h.deps.database.db, owner, { onError: () => undefined })) as Queue[],
        "connector_resource_templates_review",
      );
    const def = (uri: string) => JSON.stringify({ uriTemplate: uri, name: uri });
    const { rows } = await h.admin.query(
      `INSERT INTO connectors (name, url, auth_kind) VALUES ('resources-attn', 'https://mcp.example.test/mcp', 'api_key') RETURNING id`,
    );
    const cid = (rows[0] as { id: string }).id;
    const add = (uri: string, state: string, approved: boolean, proposed: boolean) =>
      h.admin.query(
        `INSERT INTO connector_resource_templates
           (connector_id, uri_template, definition, pinned_hash, state, proposed, approved_at)
         VALUES ($1, $2, $3::jsonb, $4, $5, $6::jsonb, $7)`,
        [
          cid,
          uri,
          def(uri),
          "a".repeat(64),
          state,
          proposed
            ? JSON.stringify({ definition: JSON.parse(def(uri)), hash: "b".repeat(64) })
            : null,
          approved ? new Date() : null,
        ],
      );
    try {
      await add("db://ok/{id}", "approved", true, false);
      await add("db://off/{id}", "disabled", false, false);
      // Turned off by a Site admin, then changed upstream: still off, nobody waits.
      await add("db://off-changed/{id}", "disabled", false, true);
      expect(await count()).toMatchObject({ count: 0, oldestAt: null });
      await add("db://new/{id}", "pending", false, false);
      await add("db://changed/{id}", "disabled", true, true);
      expect(await count()).toMatchObject({
        category: "approval",
        count: 2,
        href: "/admin/site/connectors",
      });
    } finally {
      await h.admin.query(`DELETE FROM connectors WHERE id = $1`, [cid]);
    }
  });

  // KOBE-931 (system-health §7, D5): red rows of the System health page, the oldest's age.
  it("counts System health problems: current red rows only, aged by when they turned red", async () => {
    const owner = { userId: ids.owner, siteRole: "owner" as const, grants: [] };
    const now = Date.now();
    const at = (ms: number) => new Date(now - ms).toISOString();
    await h.admin.query(`DELETE FROM system_health_latest`);
    try {
      await h.admin.query(
        `INSERT INTO system_health_latest (check_id, status, label, checked_at, changed_at) VALUES
           ('postgres', 'red', 'Not reachable', $1, $2),
           ('nodes', 'red', '1 of 2 nodes ready', $1, $3),
           ('deployments', 'yellow', 'web below desired replicas', $1, $3),
           -- Stale (no pass for 10 min): read as unknown, never counted.
           ('team_reconcile', 'red', '1 of 2 namespaces failed', $4, $4)`,
        [at(5_000), at(3_600_000), at(600_000), at(600_000)],
      );
      const qs = (await siteAttention(h.deps.database.db, owner, {
        onError: () => undefined,
      })) as Queue[];
      expect(byKind(qs, "system_health_problems")).toMatchObject({
        category: "attention",
        count: 2,
        oldestAt: at(3_600_000),
        href: "/admin/site/health",
      });
    } finally {
      await h.admin.query(`DELETE FROM system_health_latest`);
    }
    const after = await siteAttention(h.deps.database.db, owner, { onError: () => undefined });
    expect(byKind(after as Queue[], "system_health_problems")).toMatchObject({
      count: 0,
      oldestAt: null,
    });
  });
});

describe("one failing queue never hides the others (review M2)", () => {
  const broken = { kind: "skill_promotions", category: "approval", href: "/x" } as const;

  it("Workspace: the failing queue is an error, the queues around it still count", async () => {
    const failed: string[] = [];
    const [first, , , , egress] = TEAM_QUEUES;
    if (!first || !egress) throw new Error("queue list changed");
    const qs = await teamAttention(
      h.deps.database.db,
      finance,
      new Set(["team.skills.review", "team.egress.manage"] as const),
      (kind) => failed.push(kind),
      new Date(),
      [
        first,
        {
          ...broken,
          permission: "team.skills.review",
          count: (tx) => tally(tx, sql`SELECT count(*)::int AS n FROM no_such_table`),
        },
        egress,
      ],
    );
    expect(qs.map((q) => [q.kind, q.count, q.error ?? false])).toEqual([
      ["skill_reviews", 0, false],
      ["skill_promotions", null, true],
      ["egress_requests", 2, false],
    ]);
    expect(failed).toEqual(["skill_promotions"]);
  });

  it("Site: the failing queue is an error, the others still count", async () => {
    const who = { userId: ids.sam, siteRole: "admin" as const, grants: [] };
    const breakGlass = SITE_QUEUES.find((q) => q.kind === "break_glass_requests");
    if (!breakGlass) throw new Error("queue list changed");
    const qs = await siteAttention(h.deps.database.db, who, {
      onError: () => undefined,
      queues: [
        {
          kind: "team_reconcile_failed",
          category: "attention",
          href: null,
          allows: () => true,
          count: () => Promise.reject(new Error("bad row")),
        },
        breakGlass,
      ],
    });
    expect(qs.map((q) => [q.kind, q.count, q.error ?? false])).toEqual([
      ["team_reconcile_failed", null, true],
      ["break_glass_requests", 1, false],
    ]);
  });
});

describe("team reconcile record and a fresh install (restore needs empty site_settings)", () => {
  const settingsRow = async () =>
    (await h.admin.query(`SELECT value FROM site_settings WHERE key = $1`, [TEAM_RECONCILE_KEY]))
      .rows[0] as { value: string } | undefined;

  it("a healthy reconcile writes nothing, a failing one writes, a healed one deletes", async () => {
    const db = h.deps.database.db;
    await h.admin.query(`DELETE FROM site_settings WHERE key = $1`, [TEAM_RECONCILE_KEY]);
    await recordTeamReconcile(db, { namespaces: 3, failed: 0 }, 300);
    expect(await settingsRow()).toBeUndefined();
    await recordTeamReconcile(db, { namespaces: 3, failed: 1 }, 300);
    expect(JSON.parse((await settingsRow())?.value ?? "{}")).toMatchObject({ failed: 1 });
    await recordTeamReconcile(db, { namespaces: 3, failed: 0 }, 300);
    expect(await settingsRow()).toBeUndefined();
  });
});
