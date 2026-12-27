import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEAM_TABLES, quoteIdent, verifyAuditChain, withTeam, type KaijuTx } from "@kaiju/db";
import { gatewayTeamName } from "../models/desired.js";
import { FakeBifrost } from "../models/testing/fake-bifrost.js";
import type { BlobStore } from "../retention/blobs.js";
import { LABEL_TEAM_ID, LABEL_TEAM_NAMESPACE } from "../sandbox/constants.js";
import { runWithAuditContext } from "../audit/context.js";
import { deliverBreakGlassNotifications } from "../break-glass/outbox.js";
import { revokeGrant } from "../break-glass/store.js";
import { reviewDetail } from "../skills/registry/review-detail.js";
import type { TestBrowser } from "../testing/browser.js";
import { createFakeKube, type FakeKube } from "../testing/fake-kube.js";
import { openHarness, type Harness } from "../testing/harness.js";
import { MemoryObjects } from "../testing/memory-objects.js";
import { runDeletionPass, type DeletionJobDeps } from "./deletion-job.js";
import { objectStorageStep } from "./object-storage.js";
import { parseProgress } from "./progress.js";
import { settlementStep } from "./settlement.js";
import { tombstoneSlug } from "./tombstone.js";
import { verifyStep } from "./verify.js";

/**
 * KOBE-796 (DW-9, spec delete-workspace §5.10, §5.11, §5.12, §5.14): the deletion job's site-level
 * settlement and verification steps and the tombstone, against real Postgres, an in-memory bucket
 * with a key prefix, a fake Kubernetes API and a fake Bifrost; a live Workspace's site-wide rows
 * are checked unchanged.
 */
const PREFIX = "kaiju/";
const hex = (s: string) => createHash("sha256").update(s).digest("hex");

let h: Harness;
let as: { admin: TestBrowser; admin2: TestBrowser; owner: TestBrowser; member: TestBrowser };
const ids: Record<string, string> = {};
let live = "";
const objects = new MemoryObjects();
const store: BlobStore = { objects, prefix: PREFIX };
const bifrost = new FakeBifrost();
let kube: FakeKube = createFakeKube();

type Fixture = (tx: KaijuTx, teamId: string) => Promise<void>;
let fixtures: Readonly<Record<string, Fixture>> = {};

async function probeFixtures(): Promise<Readonly<Record<string, Fixture>>> {
  const path = fileURLToPath(
    new URL("../../../../packages/db/src/testing/probe-fixtures/index.ts", import.meta.url),
  );
  const mod = (await import(path)) as { PROBE_FIXTURES: Readonly<Record<string, Fixture>> };
  return mod.PROBE_FIXTURES;
}

async function asReplica(text: string, params: unknown[] = []): Promise<void> {
  await h.admin.query(`SET session_replication_role = replica`);
  try {
    await h.admin.query(text, params);
  } finally {
    await h.admin.query(`SET session_replication_role = origin`);
  }
}

/** A Workspace with a row in every team table (`full`) or none, its member `ids.member`. */
async function seed(name: string, slug: string, full: boolean): Promise<string> {
  const id = randomUUID();
  await h.admin.query(`INSERT INTO teams (id, slug, name, settings) VALUES ($1, $2, $3, $4)`, [
    id,
    slug,
    name,
    JSON.stringify({ probe: true }),
  ]);
  if (full) {
    for (const table of TEAM_TABLES) {
      const fixture = fixtures[table];
      if (!fixture) throw new Error(`no probe fixture for ${table}`);
      await withTeam(h.deps.database.db, id, (tx) => fixture(tx, id));
    }
  }
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member')
     ON CONFLICT DO NOTHING`,
    [id, ids.member],
  );
  return id;
}

async function makeDue(id: string): Promise<void> {
  await asReplica(
    `UPDATE teams SET state = 'pending_deletion', deletion_requested_by = $2,
            deletion_requested_at = now() - interval '31 days', deletion_reason = 'probe reason',
            deletion_rule = 'two_admins', deletion_approved_by = $2, deletion_self_approved = true,
            deletion_approved_at = now() - interval '30 days',
            delete_after = now() - interval '1 minute'
      WHERE id = $1`,
    [id, ids.admin],
  );
}

type ProposalState =
  "awaiting_team" | "awaiting_site" | "changes_requested" | "approved" | "rejected" | "expired";

async function proposal(team: string, state: ProposalState): Promise<string> {
  const confirmed = state === "awaiting_team" ? null : ids.admin;
  const decided = ["changes_requested", "approved", "rejected"].includes(state) ? ids.admin : null;
  const { rows } = await h.admin.query<{ id: string }>(
    `INSERT INTO site_memory_proposals (from_team_id, statement, kind, justification, state,
       proposer_id, team_confirmed_by, team_confirmed_at, decided_by, decided_at)
     VALUES ($1, 'Invoices go out on the 3rd.', 'fact', 'Finance said so.', $2, $3, $4,
       CASE WHEN $4::uuid IS NULL THEN NULL ELSE now() END, $5,
       CASE WHEN $5::uuid IS NULL THEN NULL ELSE now() END)
     RETURNING id`,
    [team, state, ids.member, confirmed, decided],
  );
  return rows[0]?.id ?? "";
}

let skillId = "";
let seq = 0;
async function submission(
  team: string,
  state: "submitted" | "in_review" | "approved",
  scope: "team" | "personal" = "team",
): Promise<string> {
  seq += 1;
  const approved = state === "approved";
  const { rows } = await h.admin.query<{ id: string }>(
    `INSERT INTO registry_versions (skill_id, semver, seq, runtime_hash, package_hash, manifest,
       provenance, source, scan, verdict, state, submitted_by, reviewed_by, approved_at,
       claimed_by, claimed_at)
     VALUES ($1, $2, $3, $4, $5, '{}', '{}', $6, '{}', 'pass', $7, $8, $9,
       CASE WHEN $10 THEN now() ELSE NULL END, $11, CASE WHEN $11::uuid IS NULL THEN NULL ELSE now() END)
     RETURNING id`,
    [
      skillId,
      `1.0.${seq}`,
      seq,
      hex(`r${seq}`),
      hex(`p${seq}`),
      JSON.stringify({ scope, teamId: team, skillId: randomUUID(), seq: 1, semver: "0.1.0" }),
      state,
      ids.member,
      approved ? ids.admin : null,
      approved,
      state === "in_review" ? ids.admin2 : null,
    ],
  );
  return rows[0]?.id ?? "";
}

/**
 * An approved break-glass grant in its window (`active`) or a pending request on `team`, asked by
 * admin2 (approved by the owner); `subject` narrows it to one person.
 */
async function grant(
  team: string,
  active: boolean,
  subject: string | null = null,
): Promise<string> {
  const id = randomUUID();
  await asReplica(
    `INSERT INTO break_glass_grants (id, team_id, admin_id, approver_id, user_id, reason, status,
       self_approved, request_expires_at, decided_at, decided_by, starts_at, expires_at)
     VALUES ($1, $2, $3, $4, $7, 'probe access', $5, false, now() + interval '24 hours',
       CASE WHEN $6 THEN now() END, CASE WHEN $6 THEN $4::uuid END,
       CASE WHEN $6 THEN now() END, CASE WHEN $6 THEN now() + interval '1 hour' END)`,
    [
      id,
      team,
      ids.admin2,
      active ? ids.owner : null,
      active ? "approved" : "pending",
      active,
      subject,
    ],
  );
  return id;
}

let providerId = "";
async function mapping(team: string): Promise<string> {
  const { rows } = await h.admin.query<{ id: string }>(
    `INSERT INTO sso_access_mappings (provider_id, claim_value, team_id, role)
     VALUES ($1, $2, $3, 'member') RETURNING id`,
    [providerId, `group-${randomUUID().slice(0, 8)}`, team],
  );
  return rows[0]?.id ?? "";
}

async function pointers(team: string, user: string = ids.member as string): Promise<void> {
  const { rows } = await h.admin.query<{ id: string }>(
    `SELECT id FROM sessions WHERE user_id = $1 LIMIT 1`,
    [user],
  );
  await h.admin.query(
    `INSERT INTO session_active_teams (session_id, team_id) VALUES ($1, $2)
     ON CONFLICT (session_id) DO UPDATE SET team_id = EXCLUDED.team_id`,
    [rows[0]?.id, team],
  );
  await h.admin.query(
    `INSERT INTO user_last_teams (user_id, team_id) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET team_id = EXCLUDED.team_id`,
    [user, team],
  );
}

let connectorId = "";
/** The Workspace's line in the Site admin's connector skill opt-out summary (KOBE-1027). */
async function optoutSummary(team: string): Promise<void> {
  await h.admin.query(
    `INSERT INTO connector_skill_optout_summary (skill_id, team_id, connector_id, workspace_name)
     VALUES ($1, $2, $3, 'A Workspace')`,
    [skillId, team, connectorId],
  );
}

const one = async <T extends Record<string, unknown>>(text: string, params: unknown[]) => {
  const { rows } = await h.admin.query<T>(text, params);
  if (!rows[0]) throw new Error(`no row: ${text}`);
  return rows[0];
};

async function teamRow(id: string) {
  const r = await one<{
    state: string;
    slug: string;
    settings: unknown;
    deleted_at: Date | null;
    deletion_summary: Record<string, unknown> | null;
    deletion_progress: unknown;
  }>(
    `SELECT state, slug, settings, deleted_at, deletion_summary, deletion_progress
       FROM teams WHERE id = $1`,
    [id],
  );
  return { ...r, progress: parseProgress(r.deletion_progress) };
}

/** Rows of the site-wide tables that name `team` (what must stay for a live Workspace). */
async function siteRows(team: string) {
  const q = async (text: string) => (await h.admin.query(text, [team])).rows;
  return {
    proposals: await q(
      `SELECT id, state FROM site_memory_proposals WHERE from_team_id = $1 ORDER BY id`,
    ),
    versions: await q(
      `SELECT id, state FROM registry_versions WHERE source->>'teamId' = $1::text ORDER BY id`,
    ),
    grants: await q(`SELECT id, status FROM break_glass_grants WHERE team_id = $1 ORDER BY id`),
    mappings: await q(`SELECT id FROM sso_access_mappings WHERE team_id = $1 ORDER BY id`),
    optouts: await q(`SELECT skill_id FROM connector_skill_optout_summary WHERE team_id = $1`),
  };
}

const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };
let clock = Date.now();

function deps(more: { kubernetes?: boolean } = {}): DeletionJobDeps {
  const db = h.deps.database.db;
  return {
    db,
    runs: h.deps.runs,
    hibernator: h.deps.teamHibernator,
    log: silent,
    now: () => new Date(clock),
    laterSteps: {
      "object-storage": objectStorageStep({ db, blobs: store, log: silent }),
      // The namespace teardown is DW-8's (tested there); here it only says done.
      kubernetes: async () => ({ done: more.kubernetes ?? true }),
      settlement: settlementStep({ db, log: silent }),
      verify: verifyStep({
        db,
        blobs: store,
        teamNamespaces: { kube, prefix: "kaiju-team-" },
        gateway: bifrost,
        log: silent,
      }),
    },
  };
}

/** Runs passes (the clock moving past any backoff) until `id` is deleted or `max` passes ran. */
async function runUntilDeleted(id: string, max = 20): Promise<void> {
  for (let n = 0; n < max; n++) {
    await runDeletionPass(deps());
    if ((await teamRow(id)).state === "deleted") return;
    clock += 2 * 60 * 60_000;
  }
}

beforeAll(async () => {
  h = await openHarness();
  ids.owner = await h.createUser("owner@dw9.test", "owner");
  ids.admin = await h.createUser("admin@dw9.test", "admin");
  ids.admin2 = await h.createUser("admin2@dw9.test", "admin");
  ids.member = await h.createUser("member@dw9.test");
  as = {
    owner: await h.signIn("owner@dw9.test"),
    admin: await h.signIn("admin@dw9.test"),
    admin2: await h.signIn("admin2@dw9.test"),
    member: await h.signIn("member@dw9.test"),
  };
  fixtures = await probeFixtures();
  const s = await one<{ id: string }>(
    `INSERT INTO registry_skills (name, summary) VALUES ('dw9-skill', 'S.') RETURNING id`,
    [],
  );
  skillId = s.id;
  connectorId = (
    await one<{ id: string }>(
      `INSERT INTO connectors (name, url) VALUES ('dw9-crm', 'https://mcp.dw9.test/mcp') RETURNING id`,
      [],
    )
  ).id;
  const p = await one<{ id: string }>(
    `INSERT INTO sso_providers (slug, display_name, kind, issuer, client_id, subject_claim,
            access_claim, managed_by, enabled)
     VALUES ('dw9', 'DW9', 'oidc', 'https://dw9.example.com', 'c', 'sub', 'roles', 'helm', true)
     RETURNING id`,
    [],
  );
  providerId = p.id;
  live = await seed("Live workspace", "dw9-live", false);
}, 300_000);

afterAll(async () => {
  await h?.close();
});

describe("site-level settlement, verification and the tombstone (KOBE-796)", () => {
  it("settles proposals, submissions, break-glass, mappings and pointers, then writes the tombstone (ac-1, ac-3, ac-4)", async () => {
    const going = await seed("Going finance", "dw9-finance", true);
    // Site-wide rows of the going Workspace.
    const open = [
      await proposal(going, "awaiting_team"),
      await proposal(going, "awaiting_site"),
      await proposal(going, "changes_requested"),
    ];
    const decided = [
      await proposal(going, "approved"),
      await proposal(going, "rejected"),
      await proposal(going, "expired"),
    ];
    const pending = [await submission(going, "submitted"), await submission(going, "in_review")];
    const catalog = await submission(going, "approved");
    const personal = await submission(going, "submitted", "personal");
    // The deletion's approver (admin) is the subject of the first: another admin revokes that one.
    const grants = [await grant(going, true, ids.admin), await grant(going, false)];
    await mapping(going);
    await pointers(going);
    await optoutSummary(going);
    // The live Workspace's own, which must not change.
    await proposal(live, "awaiting_site");
    await submission(live, "submitted");
    await grant(live, true);
    await mapping(live);
    await optoutSummary(live);
    const liveBefore = await siteRows(live);
    // Objects the object storage step keeps on purpose, which the verification must accept: a
    // key a personal skill version references, and a folder marker.
    const siteKey = `${PREFIX}teams/${going}/skills/${hex("kept")}`;
    const odd = `${PREFIX}teams/${going}/marker/`;
    objects.objects.set(siteKey, Buffer.from("x"));
    objects.objects.set(odd, Buffer.from(""));
    objects.objects.set(`${PREFIX}teams/${going}/threads/t/a`, Buffer.from("x"));
    const ps = await one<{ id: string }>(
      `INSERT INTO personal_skills (owner_user_id, slug, description, latest_version)
       VALUES ($1, 'dw9-kept', 'd', 1) RETURNING id`,
      [ids.admin],
    );
    await h.admin.query(
      `INSERT INTO personal_skill_versions (skill_id, version, semver, seq, frontmatter, source,
         content_hash, storage_key, size_bytes, file_count, uncompressed_bytes, uploaded_by)
       VALUES ($1, 1, '0.1.0', 1, '{}', 'zip', $2, $3, 1, 1, 1, $4)`,
      [ps.id, hex("dw9-site"), siteKey, ids.admin],
    );
    // What the tombstone must total, read before anything goes.
    const spend = (
      await h.admin.query<{ month: string; cost: string; tokens: string }>(
        `SELECT to_char(day::date, 'YYYY-MM') AS month, sum(cost_usd)::text AS cost,
                sum(tokens)::text AS tokens
           FROM model_spend_daily WHERE team_id = $1 GROUP BY 1 ORDER BY 1`,
        [going],
      )
    ).rows.map((r) => ({ month: r.month, costUsd: Number(r.cost), tokens: Number(r.tokens) }));
    expect(spend.length).toBeGreaterThan(0);
    const members = Number(
      (
        await one<{ n: number }>(`SELECT count(*)::int AS n FROM team_members WHERE team_id = $1`, [
          going,
        ])
      ).n,
    );
    await makeDue(going);

    await runUntilDeleted(going);

    const row = await teamRow(going);
    expect(row.state, JSON.stringify(row.progress)).toBe("deleted");
    expect(row.deleted_at).not.toBeNull();
    // ac-4: the slug is released.
    expect(row.slug).toBe(tombstoneSlug(going));
    expect(row.slug).toMatch(/^deleted-[0-9a-f]{20}$/);
    // ac-3: settings cleared, the summary written.
    expect(row.settings).toEqual({});
    const summary = row.deletion_summary ?? {};
    expect(summary).toMatchObject({
      counts: { members, threads: expect.any(Number), projects: expect.any(Number) },
      spendByMonth: spend,
      objects: { kept: 2 },
      settlement: {
        proposalsWithdrawn: 3,
        proposalsKept: 3,
        submissionsWithdrawn: 2,
        grantsRevoked: 2,
        grantsLeftToLapse: 0,
        mappingsDeleted: 1,
        pointersCleared: 2,
      },
    });
    expect((summary.counts as { threads: number }).threads).toBeGreaterThan(0);
    expect(summary.bytes).toEqual(expect.any(Number));
    expect(summary.rowsTotal).toBeGreaterThan(TEAM_TABLES.length / 2);
    expect(summary.firstActivityAt).toEqual(expect.any(String));
    expect(summary.lastActivityAt).toEqual(expect.any(String));
    expect((summary.spend as { tokens: number }).tokens).toBe(
      spend.reduce((a, m) => a + m.tokens, 0),
    );
    // Every team table is empty; the kept objects are still there.
    for (const t of TEAM_TABLES) {
      const n = await one<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${quoteIdent(t)} WHERE team_id = $1`,
        [going],
      );
      expect(n.n, t).toBe(0);
    }
    expect([...objects.objects.keys()].filter((k) => k.includes(going)).sort()).toEqual(
      [siteKey, odd].sort(),
    );

    // ac-1: open proposals withdrawn, decided ones kept; every row stays.
    for (const id of open) {
      expect(
        (
          await one<{ state: string }>(`SELECT state FROM site_memory_proposals WHERE id = $1`, [
            id,
          ])
        ).state,
      ).toBe("withdrawn");
    }
    expect(
      (
        await h.admin.query<{ state: string }>(
          `SELECT state FROM site_memory_proposals WHERE id = ANY($1) ORDER BY state`,
          [decided],
        )
      ).rows.map((r) => r.state),
    ).toEqual(["approved", "expired", "rejected"]);
    // Pending team submissions retracted, the approved catalog version and a personal one kept.
    for (const id of pending) {
      const v = await one<{ state: string; claimed_by: string | null }>(
        `SELECT state, claimed_by FROM registry_versions WHERE id = $1`,
        [id],
      );
      expect(v).toEqual({ state: "retracted", claimed_by: null });
      const ev = await one<{ action: string; actor_id: string; note: string }>(
        `SELECT action, actor_id, note FROM registry_review_events WHERE version_id = $1
          ORDER BY id DESC LIMIT 1`,
        [id],
      );
      expect(ev).toMatchObject({ action: "retracted", actor_id: ids.admin });
      expect(ev.note).toMatch(/workspace that submitted it was deleted/);
    }
    expect(
      (await one<{ state: string }>(`SELECT state FROM registry_versions WHERE id = $1`, [catalog]))
        .state,
    ).toBe("approved");
    expect(
      (
        await one<{ state: string }>(`SELECT state FROM registry_versions WHERE id = $1`, [
          personal,
        ])
      ).state,
    ).toBe("submitted");
    // Reviewers see the approved version's source as the deleted workspace.
    const detail = await reviewDetail(h.deps.database.db, catalog, ids.admin ?? "");
    expect(detail?.source.teamName).toBe("deleted workspace Going finance");
    // Break-glass revoked by the system (rows kept), mappings and pointers gone.
    // Revoked through the existing rule, in a site admin's name (never the subject's).
    const other = [ids.owner ?? "", ids.admin2 ?? ""].sort()[0];
    for (const [id, by] of [
      [grants[0], other],
      [grants[1], ids.admin],
    ] as const) {
      const g = await one<{ status: string; decided_by: string | null; ended_at: Date | null }>(
        `SELECT status, decided_by, ended_at FROM break_glass_grants WHERE id = $1`,
        [id],
      );
      expect(g).toMatchObject({ status: "revoked", decided_by: by });
      expect(g.ended_at).not.toBeNull();
    }
    // The people told hear why it ended.
    await deliverBreakGlassNotifications(h.deps);
    const told = h.mailer.sent.filter((m) =>
      m.subject.includes("Break-glass access to the Going finance team was revoked"),
    );
    expect(told.length).toBeGreaterThan(0);
    for (const m of told) expect(m.text).toContain("It ended because the workspace was deleted.");
    for (const t of [
      "sso_access_mappings",
      "session_active_teams",
      "user_last_teams",
      "connector_skill_optout_summary",
    ]) {
      expect(
        (
          await one<{ n: number }>(`SELECT count(*)::int AS n FROM ${t} WHERE team_id = $1`, [
            going,
          ])
        ).n,
        t,
      ).toBe(0);
    }
    // The live Workspace's site-wide rows are unchanged.
    expect(await siteRows(live)).toEqual(liveBefore);

    // The audit trail: withdrawals, retractions, revocations, mapping deletion, steps, deleted.
    const { rows: events } = await h.admin.query<{
      action: string;
      target: Record<string, unknown>;
    }>(
      `SELECT action, target FROM audit_log
        WHERE team_id = $1 OR target->>'teamId' = $1::text
           OR target->>'registryVersionId' = ANY($2) ORDER BY seq`,
      [going, pending],
    );
    const actions = events.map((e) => e.action);
    expect(actions.filter((a) => a === "memory.site_proposal.withdrawn")).toHaveLength(3);
    expect(events.filter((e) => e.action === "registry.retracted")).toEqual(
      pending.map(() =>
        expect.objectContaining({
          target: expect.objectContaining({ reason: "workspace_deletion" }),
        }),
      ),
    );
    expect(
      events.filter(
        (e) =>
          e.action === "governance.break_glass.revoked" && e.target.reason === "workspace_deletion",
      ),
    ).toHaveLength(2);
    expect(actions).toContain("identity.sso.mapping.deleted");
    const steps = events
      .filter((e) => e.action === "governance.workspace_deletion.step_completed")
      .map((e) => e.target.step);
    expect(steps.slice(-2)).toEqual(["settlement", "verify"]);
    expect(actions.at(-1)).toBe("governance.workspace.deleted");

    // ac-4: a new Workspace can take the old slug; nobody can take a tombstone's.
    const again = await as.owner.post("/v1/site/teams", {
      slug: "dw9-finance",
      name: "Finance again",
      adminUserId: ids.member,
    });
    expect(again.status, JSON.stringify(again.json)).toBe(201);
    const reserved = await as.owner.post("/v1/site/teams", {
      slug: "deleted-0123456789abcdef0123",
      name: "Sneaky",
      adminUserId: ids.member,
    });
    expect(reserved.status).toBe(400);
    // The tombstone in GET …/deletion.
    const view = await as.admin.get(`/v1/site/teams/${going}/deletion`);
    expect(view.status).toBe(200);
    expect(view.json.deletion).toMatchObject({
      state: "deleted",
      progress: null,
      tombstone: {
        deletedAt: expect.any(String),
        summary: expect.objectContaining({ spendByMonth: spend }),
      },
    });
    // Nothing more can happen to it: no new break-glass request on a deleted Workspace.
    await expect(
      h.admin.query(
        `INSERT INTO break_glass_grants (team_id, admin_id, reason) VALUES ($1, $2, 'late')`,
        [going, ids.admin],
      ),
    ).rejects.toMatchObject({ code: "55000" });
  }, 300_000);

  it("revokes several active break-glass grants in one settlement batch (KOBE-1049)", async () => {
    // Each active grant's revocation notifies the team's admins, which reads them in the team's
    // context: the batch must read them once, not set the team again per grant.
    const going = await seed("Going twice", "dw9-twice", false);
    const grants = [await grant(going, true), await grant(going, true, ids.member)];
    await makeDue(going);

    await runUntilDeleted(going);

    const row = await teamRow(going);
    expect(row.state, JSON.stringify(row.progress)).toBe("deleted");
    expect(row.deletion_summary?.settlement).toMatchObject({ grantsRevoked: 2 });
    for (const id of grants) {
      const g = await one<{ status: string }>(
        `SELECT status FROM break_glass_grants WHERE id = $1`,
        [id],
      );
      expect(g.status).toBe("revoked");
    }
  }, 300_000);

  it("settles the team-id columns of the deletion plan: clears builder holds, keeps the rest (KOBE-1096)", async () => {
    const going = await seed("Going builder", "dw9-builder", false);
    const fixture = fixtures.team_agent_version_checks;
    if (!fixture) throw new Error("no probe fixture for team_agent_version_checks");
    // A team agent's check names the eval's team: its own Workspace.
    await withTeam(h.deps.database.db, going, (tx) => fixture(tx, going));
    await asReplica(
      `UPDATE team_agent_version_checks SET eval_team_id = team_id WHERE team_id = $1`,
      [going],
    );
    const agent = async (slug: string, set: Record<string, string>): Promise<string> => {
      const cols = Object.keys(set);
      const { rows } = await h.admin.query<{ id: string }>(
        `INSERT INTO site_agents (scope, owner_user_id, slug, frontmatter, prompt${cols
          .map((c) => `, ${c}`)
          .join("")})
         VALUES ('personal', $1, $2, '{"name":"B"}', 'x'${cols.map((_, i) => `, $${i + 3}`).join("")})
         RETURNING id`,
        [ids.member, slug, ...Object.values(set)],
      );
      return rows[0]?.id ?? "";
    };
    // A draft held by a run of the going Workspace, one held by a live one's, and a bound fork.
    const goingRun = randomUUID();
    const liveRun = randomUUID();
    const held = await agent("dw9-held", { builder_team_id: going, builder_run_id: goingRun });
    const liveHeld = await agent("dw9-live-held", {
      builder_team_id: live,
      builder_run_id: liveRun,
    });
    const bound = await agent("dw9-bound", { bound_team_id: going });
    // Records and cursors that name it and stay (FKs off: only the column matters here).
    const check = randomUUID();
    await asReplica(
      `INSERT INTO site_agent_version_checks (id, agent_id, version, status, eval_team_id)
       VALUES ($1, $2, 1, 'not_evaluated', $3)`,
      [check, bound, going],
    );
    const sync = randomUUID();
    await asReplica(
      `INSERT INTO connector_skill_syncs (id, connector_id, reason, status, started_at, finished_at, after_team_id)
       VALUES ($1, $2, 'approved', 'failed', now(), now(), $3)`,
      [sync, connectorId, going],
    );
    const defaultSync = randomUUID();
    await asReplica(
      `INSERT INTO skill_default_syncs (id, skill_id, kind, requested_by, status, started_at, finished_at, after_team_id)
       VALUES ($1, $2, 'remove', $3, 'failed', now(), now(), $4)`,
      [defaultSync, skillId, ids.admin, going],
    );
    await makeDue(going);

    await runUntilDeleted(going);

    const row = await teamRow(going);
    expect(row.state, JSON.stringify(row.progress)).toBe("deleted");
    // clear: the hold by a run that is gone is released; another Workspace's stays.
    const builder = async (id: string) =>
      one<{
        builder_team_id: string | null;
        builder_run_id: string | null;
        bound_team_id: string | null;
      }>(`SELECT builder_team_id, builder_run_id, bound_team_id FROM site_agents WHERE id = $1`, [
        id,
      ]);
    expect(await builder(held)).toEqual({
      builder_team_id: null,
      builder_run_id: null,
      bound_team_id: null,
    });
    expect(await builder(liveHeld)).toMatchObject({
      builder_team_id: live,
      builder_run_id: liveRun,
    });
    expect(row.deletion_summary?.settlement).toMatchObject({ pointersCleared: 1 });
    // delete: the team agent's checks went with the Workspace.
    expect(
      (
        await one<{ n: number }>(
          `SELECT count(*)::int AS n FROM team_agent_version_checks WHERE eval_team_id = $1`,
          [going],
        )
      ).n,
    ).toBe(0);
    // keep: they name the tombstone, which stays.
    expect((await builder(bound)).bound_team_id).toBe(going);
    expect(
      await one(`SELECT eval_team_id FROM site_agent_version_checks WHERE id = $1`, [check]),
    ).toEqual({ eval_team_id: going });
    expect(
      await one(`SELECT after_team_id FROM connector_skill_syncs WHERE id = $1`, [sync]),
    ).toEqual({ after_team_id: going });
    expect(
      await one(`SELECT after_team_id FROM skill_default_syncs WHERE id = $1`, [defaultSync]),
    ).toEqual({ after_team_id: going });
    expect(await one(`SELECT id FROM teams WHERE id = $1`, [going])).toEqual({ id: going });
    await asReplica(`DELETE FROM site_agent_version_checks WHERE id = $1`, [check]);
    await h.admin.query(`DELETE FROM connector_skill_syncs WHERE id = $1`, [sync]);
    await h.admin.query(`DELETE FROM skill_default_syncs WHERE id = $1`, [defaultSync]);
  }, 300_000);

  it("settles two Workspaces with several rows of each kind in the same passes (KOBE-1106)", async () => {
    const goingA = await seed("Going two A", "dw9-two-a", false);
    const goingB = await seed("Going two B", "dw9-two-b", false);
    const second = await one<{ id: string }>(
      `INSERT INTO registry_skills (name, summary) VALUES ('dw9-skill-2', 'S.') RETURNING id`,
      [],
    );
    const going = [goingA, goingB];
    const open: string[] = [];
    const pending: string[] = [];
    const maps: string[] = [];
    for (const t of going) {
      open.push(await proposal(t, "awaiting_team"), await proposal(t, "changes_requested"));
      pending.push(await submission(t, "submitted"), await submission(t, "in_review"));
      maps.push(await mapping(t), await mapping(t));
      await optoutSummary(t);
      await h.admin.query(
        `INSERT INTO connector_skill_optout_summary (skill_id, team_id, connector_id, workspace_name)
         VALUES ($1, $2, $3, 'A Workspace')`,
        [second.id, t, connectorId],
      );
    }
    await pointers(goingA, ids.member as string);
    await pointers(goingB, ids.admin as string);
    const grants = [
      await grant(goingA, true),
      await grant(goingA, false),
      await grant(goingB, true),
    ];
    // The live Workspace's rows stay.
    await proposal(live, "awaiting_site");
    await mapping(live);
    const liveBefore = await siteRows(live);
    for (const t of going) await makeDue(t);

    for (let n = 0; n < 20; n++) {
      await runDeletionPass(deps());
      const states = await Promise.all(going.map(async (t) => (await teamRow(t)).state));
      if (states.every((st) => st === "deleted")) break;
      clock += 2 * 60 * 60_000;
    }

    for (const t of going) {
      const row = await teamRow(t);
      expect(row.state, JSON.stringify(row.progress)).toBe("deleted");
      expect(row.deletion_summary?.settlement).toMatchObject({
        proposalsWithdrawn: 2,
        submissionsWithdrawn: 2,
        mappingsDeleted: 2,
        pointersCleared: 2,
      });
      const rows = await siteRows(t);
      expect(rows.mappings).toEqual([]);
      expect(rows.optouts).toEqual([]);
      expect(rows.proposals.map((p) => p.state)).toEqual(["withdrawn", "withdrawn"]);
    }
    for (const id of pending) {
      const v = await one<{ state: string }>(`SELECT state FROM registry_versions WHERE id = $1`, [
        id,
      ]);
      expect(v.state).toBe("retracted");
    }
    for (const id of grants) {
      const g = await one<{ status: string }>(
        `SELECT status FROM break_glass_grants WHERE id = $1`,
        [id],
      );
      expect(g.status).toBe("revoked");
    }
    const audited = await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_log WHERE action = 'memory.site_proposal.withdrawn'
          AND team_id = ANY($1)`,
      [going],
    );
    expect(audited.n).toBe(4);
    expect(await siteRows(live)).toEqual(liveBefore);
  }, 300_000);

  it("leaves a failing check named in deleting, sends the job back to its step, then deletes (ac-2)", async () => {
    const going = await seed("Going leftovers", "dw9-left", false);
    await makeDue(going);
    // A namespace labelled for this Workspace that the (no-op) Kubernetes step left behind.
    kube = createFakeKube();
    const ns = "kaiju-team-dw9-left";
    kube.seed({
      apiVersion: "v1",
      kind: "Namespace",
      metadata: { name: ns, labels: { [LABEL_TEAM_NAMESPACE]: "true", [LABEL_TEAM_ID]: going } },
    });
    // Run to the verification, which then finds the namespace.
    await runDeletionPass(deps());
    let row = await teamRow(going);
    expect(row.state).toBe("deleting");
    expect(row.progress.verification).toMatchObject({ failed: "namespace", attempts: 1 });
    expect(row.progress.unit).toBe("step:kubernetes");
    expect(row.progress.lastError).toMatchObject({
      step: "verify",
      message: "nothing-left check failed: namespace",
    });
    // A site admin's own revocation while the Workspace is deleting keeps the usual wording
    // (review R2-L1: the reason comes from the audit event, not from the timing).
    const manual = await grant(going, true);
    const revoked = await runWithAuditContext(
      { actor: { kind: "user", id: ids.admin ?? "" }, ip: null, userAgent: null },
      () => revokeGrant(h.deps.database.db, ids.admin ?? "", manual),
    );
    expect(revoked.ok).toBe(true);
    const before = h.mailer.sent.length;
    await deliverBreakGlassNotifications(h.deps);
    const manualMails = h.mailer.sent
      .slice(before)
      .filter((m) =>
        m.subject.includes("Break-glass access to the Going leftovers team was revoked"),
      );
    expect(manualMails.length).toBeGreaterThan(0);
    for (const m of manualMails) {
      expect(m.text).not.toContain("It ended because the workspace was deleted.");
      expect(m.text).toContain("ended it before it expired.");
    }
    let view = await as.admin.get(`/v1/site/teams/${going}/deletion`);
    expect(view.json.deletion.progress).toMatchObject({
      verification: { failedCheck: "namespace", attempts: 1 },
      lastError: { message: "nothing-left check failed: namespace" },
    });

    // The namespace goes; a row appears in a team table (as if a step had missed it).
    await kube.delete({ apiVersion: "v1", kind: "Namespace", name: ns });
    await withTeam(h.deps.database.db, going, async (tx) => {
      const fixture = fixtures.team_retention;
      if (!fixture) throw new Error("no team_retention fixture");
      await fixture(tx, going);
    });
    clock += 2 * 60 * 60_000;
    await runDeletionPass(deps());
    row = await teamRow(going);
    // The verification found the row and sent the job back to the table's own step, which
    // deleted it on the next pass.
    expect(row.progress.verification).toMatchObject({
      failed: "table:team_retention",
      attempts: 2,
    });
    expect(row.progress.unit).toBe("table:team_retention");

    // The gateway still has the Workspace's team: named, nothing to rewind (the sync removes it).
    bifrost.teams.set("gw", { id: "gw", name: gatewayTeamName(going), customerId: undefined });
    clock += 2 * 60 * 60_000;
    await runDeletionPass(deps());
    row = await teamRow(going);
    expect(row.state).toBe("deleting");
    expect(row.progress.verification).toMatchObject({ failed: "gateway", attempts: 3 });
    expect(row.progress.unit).toBe("step:verify");
    view = await as.admin.get(`/v1/site/teams/${going}/deletion`);
    expect(view.json.deletion.progress.verification.failedCheck).toBe("gateway");

    bifrost.teams.delete("gw");
    await runUntilDeleted(going);
    row = await teamRow(going);
    expect(row.state).toBe("deleted");
    expect(row.progress.verification).toBeNull();
    expect(row.slug).toBe(tombstoneSlug(going));
  }, 300_000);

  it("leaves a valid audit chain holding every event of §5.12 after a whole deletion (ac-5)", async () => {
    // The Site owner changes the rule and changes it back.
    expect(
      (await as.owner.put("/v1/site/settings", { workspaceDeletionRule: "owner_only" })).status,
    ).toBe(200);
    expect(
      (await as.owner.put("/v1/site/settings", { workspaceDeletionRule: "two_admins" })).status,
    ).toBe(200);
    const created = await as.owner.post("/v1/site/teams", {
      slug: "dw9-chain",
      name: "Chain",
      adminUserId: ids.member,
    });
    expect(created.status).toBe(201);
    const team = created.json.team.id as string;
    const path = (step = "") => `/v1/site/teams/${team}/deletion${step}`;
    const REASON = "The project ended and its data is archived elsewhere.";
    const ok = async (p: Promise<{ status: number; json: unknown }>) => {
      const res = await p;
      expect(res.status, JSON.stringify(res.json)).toBeLessThan(300);
    };
    // Requested and denied; requested and withdrawn; requested, approved, cancelled.
    await ok(as.admin.post(path(), { reason: REASON, slug: "dw9-chain" }));
    await ok(as.admin2.post(path("/deny"), {}));
    await ok(as.admin.post(path(), { reason: REASON, slug: "dw9-chain" }));
    await ok(as.admin.post(path("/withdraw"), {}));
    await ok(as.admin.post(path(), { reason: REASON, slug: "dw9-chain" }));
    await ok(as.admin2.post(path("/approve"), { slug: "dw9-chain" }));
    await ok(as.admin.post(path("/cancel"), { reason: REASON }));
    // Requested and approved again; the grace period ends (a test shortcut).
    await ok(as.admin.post(path(), { reason: REASON, slug: "dw9-chain" }));
    await ok(as.admin2.post(path("/approve"), { slug: "dw9-chain" }));
    await asReplica(`UPDATE teams SET delete_after = now() - interval '1 minute' WHERE id = $1`, [
      team,
    ]);
    // A hold placed mid-deletion halts it; released and confirmed, it resumes.
    await runDeletionPass({ ...deps(), laterSteps: {} });
    expect((await teamRow(team)).state).toBe("deleting");
    const hold = randomUUID();
    await asReplica(
      `INSERT INTO legal_holds (id, team_id, reason, status, placed_by, approved_by, approved_at,
                                self_approved)
       VALUES ($1, $2, 'probe hold', 'active', $3, $3, now(), true)`,
      [hold, team, ids.admin],
    );
    await runDeletionPass(deps());
    expect((await teamRow(team)).progress.halted).toBe("legal_hold");
    await asReplica(
      `UPDATE legal_holds SET status = 'released', release_requested_by = $2,
              release_requested_at = now(), release_reason = 'probe done', released_by = $2,
              released_at = now(), release_self_approved = true
        WHERE id = $1`,
      [hold, ids.admin],
    );
    await ok(as.admin.post(path("/confirm"), {}));
    clock += 60_000;
    await runUntilDeleted(team);
    expect((await teamRow(team)).state).toBe("deleted");

    const { rows } = await h.admin.query<{ action: string }>(
      `SELECT DISTINCT action FROM audit_log
        WHERE team_id = $1 OR action = 'governance.workspace_deletion_rule.changed'`,
      [team],
    );
    const actions = new Set(rows.map((r) => r.action));
    for (const event of [
      "governance.workspace_deletion.requested",
      "governance.workspace_deletion.approved",
      "governance.workspace_deletion.denied",
      "governance.workspace_deletion.withdrawn",
      "governance.workspace_deletion.cancelled",
      "governance.workspace_deletion.started",
      "governance.workspace_deletion.halted",
      "governance.workspace_deletion.resumed",
      "governance.workspace_deletion.step_completed",
      "governance.workspace.deleted",
      "governance.workspace_deletion_rule.changed",
    ]) {
      expect(actions.has(event), event).toBe(true);
    }
    expect(await verifyAuditChain(h.deps.database.db)).toMatchObject({ ok: true });
  }, 300_000);
});
