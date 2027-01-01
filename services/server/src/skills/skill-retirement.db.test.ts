import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_ACTOR, withTeam } from "@kaiju/db";
import { runWithAuditContext } from "../audit/context.js";
import { loadCatalogFacts } from "../runs/catalog-facts.js";
import { seedDefaultSkillInstalls } from "./default-sync-team.js";
import { hashOf } from "../testing/catalog-seed.js";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-340 (SK31, U34): Deprecate, Withdraw, Revoke and Unrevoke. Each act's effect on new
 * installs, pins, tracking and member adds; who may act; notices in-app and by email; the audit.
 */
let h: Harness;
const NAME = "retire-me";
const OTHER = "retire-other";
let skillId = "";
let otherId = "";
const v: Record<string, string> = {};
const teams = {
  t1: randomUUID(),
  t2: randomUUID(),
  t3: randomUUID(),
  t4: randomUUID(),
  t5: randomUUID(),
};
const ids: Record<string, string> = {};
const as: Record<string, TestBrowser> = {};

async function user(key: string, siteRole?: "admin") {
  ids[key] = await h.createUser(`${key.toLowerCase()}@retire.test`, siteRole);
}

async function version(
  skill: string,
  name: string,
  semver: string,
  seq: number,
  runtimeOf = semver,
) {
  const r = await h.admin.query<{ id: string }>(
    `INSERT INTO registry_versions (skill_id, semver, seq, runtime_hash, package_hash, manifest,
       provenance, source, scan, verdict, state, submitted_by, reviewed_by, approved_at)
     VALUES ($1, $2, $3, $4, $5, '{}', '{}', '{}', '{}', 'pass', 'approved', $6, $7, now())
     RETURNING id`,
    [
      skill,
      semver,
      seq,
      hashOf(`${name}@${runtimeOf}:runtime`),
      hashOf(`${name}@${semver}:package`),
      ids.maintainer,
      ids.admin,
    ],
  );
  return r.rows[0]?.id as string;
}

async function install(team: string, semver: string, pinMode: string) {
  await h.admin.query(
    `INSERT INTO team_skill_installs (team_id, skill_id, version_id, pin_mode, access, installed_by)
     VALUES ($1, $2, $3, $4, 'default_on', $5)`,
    [team, skillId, v[semver], pinMode, ids.admin],
  );
}

beforeAll(async () => {
  h = await openHarness();
  for (const k of [
    "maintainer",
    "a1",
    "b1",
    "a2",
    "a3",
    "r3",
    "g3",
    "m4",
    "a5",
    "reviewer",
    "outsider",
  ])
    await user(k);
  await user("admin", "admin");
  for (const [i, team] of Object.values(teams).entries())
    await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, $3)`, [
      team,
      `retire-${i}`,
      `Retire ${i}`,
    ]);
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'team_admin'),
       ($1, $3, 'contributor'), ($4, $5, 'team_admin'), ($6, $7, 'team_admin'), ($8, $9, 'member')`,
    [teams.t1, ids.a1, ids.b1, teams.t2, ids.a2, teams.t3, ids.a3, teams.t4, ids.m4],
  );
  // Team 3 also has a member who ran 2.0.0 lately and one whose agent names the skill; team 5's
  // admin (installed later) pins a version that shares a runtime hash.
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member'),
       ($1, $3, 'contributor'), ($4, $5, 'team_admin')`,
    [teams.t3, ids.r3, ids.g3, teams.t5, ids.a5],
  );
  await h.admin.query(
    `INSERT INTO site_grants (user_id, "grant", granted_by) VALUES ($1, 'skill_reviewer', $2)`,
    [ids.reviewer, ids.admin],
  );
  const s = await h.admin.query<{ id: string }>(
    `INSERT INTO registry_skills (name, summary) VALUES ($1, 'R.'), ($2, 'O.') RETURNING id`,
    [NAME, OTHER],
  );
  skillId = s.rows[0]?.id as string;
  otherId = s.rows[1]?.id as string;
  await h.admin.query(`INSERT INTO registry_maintainers (skill_id, user_id) VALUES ($1, $2)`, [
    skillId,
    ids.maintainer,
  ]);
  for (const [i, semver] of ["1.0.0", "1.1.0", "1.2.0", "2.0.0"].entries())
    v[semver] = await version(skillId, NAME, semver, i + 1);
  await version(otherId, OTHER, "1.0.0", 1);
  // Team 1 pins 1.1.0; team 2 tracks major 1 (runs 1.2.0); team 3 tracks latest (runs 2.0.0);
  // a member of team 4 added 1.2.0 for themselves.
  await install(teams.t1, "1.1.0", "pinned");
  await install(teams.t2, "1.0.0", "within_major");
  await install(teams.t3, "1.0.0", "latest");
  const thread = randomUUID();
  await h.admin.query(
    `INSERT INTO threads (team_id, id, owner_user_id, title) VALUES ($1, $2, $3, 't')`,
    [teams.t3, thread, ids.r3],
  );
  await h.admin.query(
    `INSERT INTO runs (team_id, thread_id, trigger, status, started_at, ended_at, created_at,
       skill_refs)
     VALUES ($1, $2, 'user', 'completed', now(), now(), now() - interval '2 days', $3::jsonb)`,
    [teams.t3, thread, JSON.stringify([{ name: NAME, source: "catalog", semver: "2.0.0" }])],
  );
  const agent = randomUUID();
  await h.admin.query(
    `INSERT INTO team_agents (team_id, id, slug, frontmatter, owner_user_id)
     VALUES ($1, $2, 'namer', $3::jsonb, $4)`,
    [teams.t3, agent, JSON.stringify({ name: "Namer", skills: [NAME] }), ids.g3],
  );
  await h.admin.query(
    `INSERT INTO team_agent_versions (team_id, agent_id, version, frontmatter, prompt,
       tool_manifest, published_by, skill_manifest, draft_revision)
     VALUES ($1, $2, 1, $3::jsonb, 'p', '{}', $4, '{"skills": []}', 1)`,
    [teams.t3, agent, JSON.stringify({ name: "Namer", skills: [NAME] }), ids.g3],
  );
  await h.admin.query(`UPDATE team_agents SET current_version = 1 WHERE team_id = $1 AND id = $2`, [
    teams.t3,
    agent,
  ]);
  await h.admin.query(
    `INSERT INTO member_skill_enablements (team_id, user_id, catalog_skill_id, enabled, version_id,
       pin_mode)
     VALUES ($1, $2, $3, true, $4, 'pinned')`,
    [teams.t4, ids.m4, skillId, v["1.2.0"]],
  );
  for (const [k, team] of [
    ["maintainer", undefined],
    ["admin", undefined],
    ["reviewer", undefined],
    ["outsider", undefined],
    ["a1", teams.t1],
    ["b1", teams.t1],
    ["a2", teams.t2],
    ["a3", teams.t3],
    ["m4", teams.t4],
  ] as const) {
    as[k] = await h.signIn(`${k.toLowerCase()}@retire.test`);
    if (team) {
      expect((await as[k].put("/v1/me/teams/active", { teamId: team })).status).toBe(200);
      (as[k] as TestBrowser).team = team;
    }
  }
});

afterAll(async () => {
  await h?.close();
});

const act = (who: string, semver: string, what: string, body: object = {}) =>
  (as[who] as TestBrowser).post(
    `/v1/site/skills/catalog/${skillId}/versions/${semver}/${what}`,
    body,
  );

/** What a run in `team` (as `userId`) loads from the catalog. */
async function runs(team: string, user: string | undefined) {
  const userId = user as string;
  const facts = await withTeam(h.deps.database.db, team, (tx) =>
    loadCatalogFacts(tx, { teamId: team, userId, namedCatalog: [] }),
  );
  return {
    loads: facts.offered.map((r) => r.semver),
    omitted: facts.offeredOmissions.map((o) => o.reason),
  };
}

async function notices(team: string, userId: string | undefined) {
  const r = await h.admin.query<{ kind: string; skill_semver: string | null }>(
    `SELECT kind, skill_semver FROM notifications WHERE team_id = $1 AND user_id = $2
     ORDER BY created_at`,
    [team, userId],
  );
  return r.rows.map((n) => `${n.kind}${n.skill_semver ? `@${n.skill_semver}` : ""}`);
}

const audits = async (action: string) =>
  (
    await h.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE action = $1 ORDER BY seq`,
      [action],
    )
  ).rows.map((r) => r.target);

const installsOf = async (who: string) =>
  (await (as[who] as TestBrowser).get("/v1/team/skills/installs")).json.installs as {
    name: string;
    retirement: Record<string, unknown> | null;
  }[];

describe("Deprecate (ac-1, ac-3)", () => {
  it("a maintainer deprecates a version: installers told, banner, new installs need a Team admin", async () => {
    expect((await act("outsider", "1.1.0", "deprecate")).status).toBe(403);
    expect((await act("reviewer", "1.1.0", "deprecate")).status).toBe(403);
    const r = await act("maintainer", "1.1.0", "deprecate", { note: "Use 1.2.0." });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    // No counts in the answer (review M1): only that the notices went out.
    expect(r.json).toEqual({ state: "deprecated", notified: true });
    // Team 1 pins it: its admin is told; team 2 runs 1.2.0: not.
    expect(await notices(teams.t1, ids.a1)).toEqual(["skill.version.deprecated@1.1.0"]);
    expect(await notices(teams.t2, ids.a2)).toEqual([]);
    expect((await installsOf("a1"))[0]?.retirement).toMatchObject({
      kind: "deprecated",
      semver: "1.1.0",
    });
    // Existing pins keep working.
    expect((await runs(teams.t1, ids.a1)).loads).toEqual(["1.1.0"]);
    // New installs: a Builder is refused, a Team admin installs with the warning; members can't add.
    await h.admin.query(`DELETE FROM team_skill_installs WHERE team_id = $1`, [teams.t1]);
    const body = { version: "1.1.0", pinMode: "pinned", access: "available" };
    expect((await as.b1?.put(`/v1/team/skills/installs/${skillId}`, body))?.status).toBe(403);
    const admin = await as.a1?.put(`/v1/team/skills/installs/${skillId}`, body);
    expect([admin?.status, admin?.json.deprecated]).toEqual([200, true]);
    const add = await as.m4?.put(`/v1/me/skills/adds/${skillId}`, {
      version: "1.1.0",
      pinMode: "pinned",
    });
    expect([add?.status, add?.json.code]).toEqual([409, "deprecated"]);
    expect(await audits("registry.deprecated")).toEqual([
      expect.objectContaining({ semver: "1.1.0", from: "approved", name: NAME }),
    ]);
    // Once deprecated, deprecating again is refused.
    expect((await act("maintainer", "1.1.0", "deprecate")).status).toBe(409);
  });
});

describe("Withdraw (ac-1, ac-3)", () => {
  it("lists the versions to act on to maintainers and Site admins only", async () => {
    const path = `/v1/site/skills/catalog/${skillId}/versions`;
    const m = await (as.maintainer as TestBrowser).get(path);
    expect(m.json).toMatchObject({ status: "active", mayRetire: false });
    expect((m.json.versions as { semver: string; state: string }[]).map((x) => x.state)).toEqual([
      "approved",
      "approved",
      "deprecated",
      "approved",
    ]);
    expect((await (as.admin as TestBrowser).get(path)).json.mayRetire).toBe(true);
    expect((await (as.outsider as TestBrowser).get(path)).status).toBe(403);
  });

  it("Site admins only; tracking moves within range, pins keep it with a notice", async () => {
    expect((await act("maintainer", "1.2.0", "withdraw")).status).toBe(403);
    expect((await act("reviewer", "1.2.0", "withdraw")).status).toBe(403);
    h.mailer.sent.length = 0;
    const r = await act("admin", "1.2.0", "withdraw");
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    // Team 2 tracked 1.2.0: it moves to the next highest approved-or-deprecated in major 1.
    expect((await runs(teams.t2, ids.a2)).loads).toEqual(["1.1.0"]);
    // The member's own pin on 1.2.0 keeps working, with "Withdrawn — choose a version".
    expect((await runs(teams.t4, ids.m4)).loads).toEqual(["1.2.0"]);
    const mine = await as.m4?.get("/v1/me/skills/adds");
    expect(mine?.json.adds[0].retirement).toMatchObject({ kind: "withdrawn", semver: "1.2.0" });
    expect(await notices(teams.t2, ids.a2)).toEqual(["skill.version.withdrawn@1.2.0"]);
    expect(await notices(teams.t4, ids.m4)).toEqual(["skill.version.withdrawn@1.2.0"]);
    // Maintainers are emailed; installers are told in-app.
    await h.mailer.settle();
    expect(h.mailer.to("maintainer@retire.test")).toHaveLength(1);
    expect(h.mailer.to("a2@retire.test")).toEqual([]);
    // No new installs or pins.
    const pin = await as.a2?.post(`/v1/team/skills/installs/${skillId}/move`, { version: "1.2.0" });
    expect([pin?.status, pin?.json.code]).toEqual([409, "not_installable"]);
  });
});

describe("Revoke and Unrevoke (ac-1, ac-3)", () => {
  it("blocklists the hash, stops it everywhere, never moves across majors, and undoes", async () => {
    h.mailer.sent.length = 0;
    expect((await act("maintainer", "2.0.0", "revoke")).status).toBe(403);
    const r = await act("admin", "2.0.0", "revoke", { note: "Leaks data." });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const listed = await h.admin.query(`SELECT 1 FROM skill_blocklist WHERE content_hash = $1`, [
      hashOf(`${NAME}@2.0.0:runtime`),
    ]);
    expect(listed.rows).toHaveLength(1);
    // Team 3 tracked latest: major 2 has nothing left, and it never drops back to major 1.
    expect(await runs(teams.t3, ids.a3)).toEqual({ loads: [], omitted: ["revoked"] });
    // An agent naming it gets it through the install: omitted the same way.
    const named = await withTeam(h.deps.database.db, teams.t3, (tx) =>
      loadCatalogFacts(tx, { teamId: teams.t3, userId: ids.a3 as string, namedCatalog: [NAME] }),
    );
    expect(named.named).toEqual([]);
    expect(named.namedOmissions).toEqual([{ name: NAME, reason: "revoked" }]);
    expect((await installsOf("a3"))[0]?.retirement).toMatchObject({
      kind: "revoked",
      semver: "1.0.0",
    });
    expect(await notices(teams.t3, ids.a3)).toEqual(["skill.version.revoked@2.0.0"]);
    // Everyone with it (review M3): the member who ran it lately and the agent's owner too.
    expect(await notices(teams.t3, ids.r3)).toEqual(["skill.version.revoked@2.0.0"]);
    expect(await notices(teams.t3, ids.g3)).toEqual(["skill.version.revoked@2.0.0"]);
    // In-app and email; and the maintainers.
    await h.mailer.settle();
    for (const who of ["a3", "r3", "g3", "maintainer"])
      expect(h.mailer.to(`${who}@retire.test`), who).toHaveLength(1);
    expect(h.mailer.to("a1@retire.test")).toEqual([]);

    // Before the undo, team 3 pins 1.0.0 and the agent's owner is deactivated: Unrevoke still
    // tells exactly the people the revoke told, and emails the active ones.
    await h.admin.query(`UPDATE team_skill_installs SET pin_mode = 'pinned' WHERE team_id = $1`, [
      teams.t3,
    ]);
    await h.admin.query(`UPDATE users SET deactivated_at = now() WHERE id = $1`, [ids.g3]);
    h.mailer.sent.length = 0;
    expect(await audits("registry.revoked")).toEqual([
      expect.objectContaining({ semver: "2.0.0", from: "approved", blocklisted: true }),
    ]);

    const u = await act("admin", "2.0.0", "unrevoke");
    expect([u.status, u.json.state]).toEqual([200, "approved"]);
    expect(
      (
        await h.admin.query(`SELECT 1 FROM skill_blocklist WHERE content_hash = $1`, [
          hashOf(`${NAME}@2.0.0:runtime`),
        ])
      ).rows,
    ).toEqual([]);
    await h.admin.query(`UPDATE team_skill_installs SET pin_mode = 'latest' WHERE team_id = $1`, [
      teams.t3,
    ]);
    await h.admin.query(`UPDATE users SET deactivated_at = NULL WHERE id = $1`, [ids.g3]);
    for (const who of ["r3", "g3"])
      expect((await notices(teams.t3, ids[who])).at(-1), who).toBe("skill.version.unrevoked@2.0.0");
    await h.mailer.settle();
    for (const who of ["a3", "r3", "maintainer"])
      expect(h.mailer.to(`${who}@retire.test`), who).toHaveLength(1);
    expect(h.mailer.to("g3@retire.test")).toEqual([]);
    expect((await runs(teams.t3, ids.a3)).loads).toEqual(["2.0.0"]);
    expect(await notices(teams.t3, ids.a3)).toEqual([
      "skill.version.revoked@2.0.0",
      "skill.version.unrevoked@2.0.0",
    ]);
    expect(await audits("registry.unrevoked")).toEqual([
      expect.objectContaining({ semver: "2.0.0", to: "approved", unblocked: true }),
    ]);
    expect((await act("admin", "2.0.0", "unrevoke")).status).toBe(409);
  });

  it("returns a withdrawn version to withdrawn, and leaves a block it didn't add", async () => {
    const hash = hashOf(`${NAME}@1.2.0:runtime`);
    await h.admin.query(
      `INSERT INTO skill_blocklist (content_hash, reason, added_by) VALUES ($1, 'Earlier.', $2)`,
      [hash, ids.admin],
    );
    expect((await act("admin", "1.2.0", "revoke")).status).toBe(200);
    expect((await audits("registry.revoked")).at(-1)).toMatchObject({
      from: "withdrawn",
      blocklisted: false,
    });
    // The member's pin on it stops.
    expect(await runs(teams.t4, ids.m4)).toEqual({ loads: [], omitted: ["revoked"] });
    const u = await act("admin", "1.2.0", "unrevoke");
    expect([u.status, u.json.state]).toEqual([200, "withdrawn"]);
    const still = await h.admin.query(`SELECT 1 FROM skill_blocklist WHERE content_hash = $1`, [
      hash,
    ]);
    expect(still.rows).toHaveLength(1);
  });

  it("keeps a block that stands for something else since (review L2)", async () => {
    const hash = hashOf(`${NAME}@2.0.0:runtime`);
    expect((await act("admin", "2.0.0", "revoke")).status).toBe(200);
    // A Site admin lifts the revoke's entry and blocks the hash again for another reason.
    await h.admin.query(`DELETE FROM skill_blocklist WHERE content_hash = $1`, [hash]);
    await h.admin.query(
      `INSERT INTO skill_blocklist (content_hash, reason, added_by) VALUES ($1, 'Malware.', $2)`,
      [hash, ids.admin],
    );
    expect((await act("admin", "2.0.0", "unrevoke")).status).toBe(200);
    expect((await audits("registry.unrevoked")).at(-1)).toMatchObject({
      unblocked: false,
      blockReplaced: true,
    });
    const still = await h.admin.query<{ reason: string }>(
      `SELECT reason FROM skill_blocklist WHERE content_hash = $1`,
      [hash],
    );
    expect(still.rows).toEqual([{ reason: "Malware." }]);
    await h.admin.query(`DELETE FROM skill_blocklist WHERE content_hash = $1`, [hash]);
  });

  it("tells and marks installs of a version that shares the revoked runtime hash (review L3)", async () => {
    v["3.0.0"] = await version(skillId, NAME, "3.0.0", 6);
    v["3.0.1"] = await version(skillId, NAME, "3.0.1", 7, "3.0.0");
    await h.admin.query(
      `INSERT INTO team_skill_installs (team_id, skill_id, version_id, pin_mode, access,
         installed_by)
       VALUES ($1, $2, $3, 'pinned', 'default_on', $4)`,
      [teams.t5, skillId, v["3.0.1"], ids.admin],
    );
    expect((await act("admin", "3.0.0", "revoke")).status).toBe(200);
    expect(await notices(teams.t5, ids.a5)).toEqual(["skill.version.revoked@3.0.0"]);
    const a5 = await h.signIn("a5@retire.test");
    expect((await a5.put("/v1/me/teams/active", { teamId: teams.t5 })).status).toBe(200);
    a5.team = teams.t5;
    const list = (await a5.get("/v1/team/skills/installs")).json.installs as {
      retirement: unknown;
    }[];
    expect(list[0]?.retirement).toMatchObject({ kind: "revoked", semver: "3.0.1" });
    expect((await act("admin", "3.0.0", "unrevoke")).status).toBe(200);
    await h.admin.query(`DELETE FROM team_skill_installs WHERE team_id = $1`, [teams.t5]);
  });
});

describe("Deprecate a whole skill (ac-1)", () => {
  it("names a replacement; every installer is told; Builders can't install any version", async () => {
    const bad = await (as.maintainer as TestBrowser).post(
      `/v1/site/skills/catalog/${skillId}/deprecate`,
      { replacementId: skillId },
    );
    expect(bad.status).toBe(422);
    const r = await (as.maintainer as TestBrowser).post(
      `/v1/site/skills/catalog/${skillId}/deprecate`,
      { replacementId: otherId },
    );
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    for (const [team, who] of [
      [teams.t1, ids.a1],
      [teams.t2, ids.a2],
      [teams.t3, ids.a3],
    ] as const)
      expect((await notices(team, who as string)).at(-1)).toBe("skill.deprecated");
    expect((await installsOf("a3"))[0]?.retirement).toMatchObject({
      kind: "deprecated",
      replacement: { id: otherId, name: OTHER },
    });
    await h.admin.query(`DELETE FROM team_skill_installs WHERE team_id = $1`, [teams.t1]);
    const b = await as.b1?.put(`/v1/team/skills/installs/${skillId}`, {
      version: "2.0.0",
      pinMode: "pinned",
      access: "available",
    });
    expect(b?.status).toBe(403);
    expect(await audits("skill.catalog.deprecated")).toEqual([
      { skillId, name: NAME, replacementId: otherId, from: "active", byAdmin: false },
    ]);
  });
});

describe("the Default sync and retired skills (review M2)", () => {
  it("never installs a deprecated skill in a new team; a live Default still installs", async () => {
    const tag = await h.admin.query<{ id: string }>(
      `SELECT id FROM registry_tags WHERE kind = 'system' AND name = 'default'`,
    );
    const otherVersion = await h.admin.query<{ id: string }>(
      `SELECT id FROM registry_versions WHERE skill_id = $1`,
      [otherId],
    );
    for (const [skill, versionId] of [
      [skillId, v["1.0.0"]],
      [otherId, otherVersion.rows[0]?.id],
    ]) {
      await h.admin.query(
        `INSERT INTO registry_skill_tags (skill_id, tag_id, added_by) VALUES ($1, $2, $3)`,
        [skill, tag.rows[0]?.id, ids.admin],
      );
      await h.admin.query(
        `INSERT INTO skill_default_syncs (skill_id, kind, major, version_id, requested_by, status,
           started_at, finished_at)
         VALUES ($1, 'add', 1, $2, $3, 'done', now(), now())`,
        [skill, versionId, ids.admin],
      );
    }
    const fresh = randomUUID();
    await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, 'retire-new', 'New')`, [
      fresh,
    ]);
    const installed = await withTeam(h.deps.database.db, fresh, (tx) =>
      runWithAuditContext({ actor: SYSTEM_ACTOR, ip: null, userAgent: null }, () =>
        seedDefaultSkillInstalls(tx, fresh),
      ),
    );
    expect(installed).toBe(1);
    const rows = await h.admin.query<{ skill_id: string }>(
      `SELECT skill_id FROM team_skill_installs WHERE team_id = $1`,
      [fresh],
    );
    expect(rows.rows).toEqual([{ skill_id: otherId }]);
  });
});

describe("Undo a deprecation", () => {
  it("maintainers and Site admins undo a version's or a skill's deprecation, audited, untold", async () => {
    const t1Before = (await notices(teams.t1, ids.a1)).length;
    expect((await act("reviewer", "1.1.0", "undeprecate")).status).toBe(403);
    expect((await act("outsider", "1.1.0", "undeprecate")).status).toBe(403);
    const u = await act("maintainer", "1.1.0", "undeprecate");
    expect([u.status, u.json.state]).toEqual([200, "approved"]);
    // Not a deprecated version: refused.
    expect((await act("maintainer", "1.1.0", "undeprecate")).status).toBe(409);
    expect((await act("admin", "1.2.0", "undeprecate")).status).toBe(409);
    expect(await audits("registry.undeprecated")).toEqual([
      expect.objectContaining({ semver: "1.1.0", to: "approved" }),
    ]);
    expect(await notices(teams.t1, ids.a1)).toHaveLength(t1Before);

    // The whole skill (deprecated above, with a replacement) returns to active, cleared.
    const path = `/v1/site/skills/catalog/${skillId}/undeprecate`;
    expect((await (as.reviewer as TestBrowser).post(path, {})).status).toBe(403);
    const s = await (as.maintainer as TestBrowser).post(path, {});
    expect([s.status, s.json.state]).toEqual([200, "active"]);
    const row = await h.admin.query(
      `SELECT status::text AS status, replacement_id FROM registry_skills WHERE id = $1`,
      [skillId],
    );
    expect(row.rows).toEqual([{ status: "active", replacement_id: null }]);
    expect((await (as.maintainer as TestBrowser).post(path, {})).status).toBe(409);

    // A skill deprecated while Unmaintained returns to Unmaintained.
    await h.admin.query(`UPDATE registry_skills SET status = 'unmaintained' WHERE id = $1`, [
      otherId,
    ]);
    const other = `/v1/site/skills/catalog/${otherId}`;
    expect((await (as.admin as TestBrowser).post(`${other}/deprecate`, {})).status).toBe(200);
    const back = await (as.admin as TestBrowser).post(`${other}/undeprecate`, {});
    expect([back.status, back.json.state]).toEqual([200, "unmaintained"]);
    expect((await audits("skill.catalog.undeprecated")).at(-1)).toMatchObject({
      skillId: otherId,
      to: "unmaintained",
    });
    await h.admin.query(`UPDATE registry_skills SET status = 'active' WHERE id = $1`, [otherId]);
  });

  it("one notice a day per deprecation, and a Site admin's deprecation only a Site admin undoes (review-341 L3, L4)", async () => {
    const before = (await notices(teams.t2, ids.a2)).length;
    // Team 2 tracks major 1 and runs 1.1.0 now: a deprecate–undo–deprecate loop tells it once.
    expect((await act("maintainer", "1.1.0", "deprecate")).status).toBe(200);
    expect((await act("maintainer", "1.1.0", "undeprecate")).status).toBe(200);
    expect((await act("maintainer", "1.1.0", "deprecate")).status).toBe(200);
    expect((await notices(teams.t2, ids.a2)).length - before).toBe(1);
    expect((await act("maintainer", "1.1.0", "undeprecate")).status).toBe(200);

    expect((await act("admin", "1.1.0", "deprecate")).status).toBe(200);
    expect((await act("maintainer", "1.1.0", "undeprecate")).status).toBe(403);
    expect((await act("admin", "1.1.0", "undeprecate")).status).toBe(200);

    const path = `/v1/site/skills/catalog/${skillId}`;
    expect((await (as.admin as TestBrowser).post(`${path}/deprecate`, {})).status).toBe(200);
    expect((await (as.maintainer as TestBrowser).post(`${path}/undeprecate`, {})).status).toBe(403);
    expect((await (as.admin as TestBrowser).post(`${path}/undeprecate`, {})).status).toBe(200);
  });
});

describe("Kaiju's own skills have no maintainers (KOBE-831 review M1)", () => {
  it("never lets a maintainer row on a Kaiju skill deprecate it or read its usage", async () => {
    const s = await h.admin.query<{ id: string }>(
      `INSERT INTO registry_skills (name, summary, publisher)
       SELECT 'docx', 'D.', 'kaiju' FROM set_config('kaiju.skill_publish', 'on', true)
       RETURNING id`,
    );
    const kaijuSkill = s.rows[0]?.id as string;
    await h.admin.query(
      `INSERT INTO registry_versions (skill_id, publisher, semver, seq, runtime_hash, package_hash,
         runtime_storage_key, runtime_size_bytes, manifest, provenance, source, scan, verdict,
         state, approved_at)
       VALUES ($1, 'kaiju', '1.0.0', 1, $2, $3, 'k', 10, '{}', '{}', '{}', '{}', 'pass',
         'approved', now())`,
      [kaijuSkill, hashOf("docx@1.0.0:runtime"), hashOf("docx@1.0.0:package")],
    );
    // The database refuses the row (migration 0262); a stray one (written with the guard off)
    // still grants nothing.
    await expect(
      h.admin.query(`INSERT INTO registry_maintainers (skill_id, user_id) VALUES ($1, $2)`, [
        kaijuSkill,
        ids.maintainer,
      ]),
    ).rejects.toMatchObject({ constraint: "registry_maintainers_not_kaiju" });
    await h.admin.query(
      `BEGIN;
       ALTER TABLE registry_maintainers DISABLE TRIGGER registry_maintainers_not_kaiju;
       INSERT INTO registry_maintainers (skill_id, user_id) VALUES ('${kaijuSkill}', '${ids.maintainer}');
       ALTER TABLE registry_maintainers ENABLE TRIGGER registry_maintainers_not_kaiju;
       COMMIT;`,
    );
    const maintainer = as.maintainer as TestBrowser;
    const base = `/v1/site/skills/catalog/${kaijuSkill}`;
    expect((await maintainer.post(`${base}/versions/1.0.0/deprecate`, {})).status).toBe(403);
    expect((await maintainer.get(`/v1/skills/catalog/${kaijuSkill}/usage`)).status).toBe(403);
    await h.admin.query(`DELETE FROM registry_maintainers WHERE skill_id = $1`, [kaijuSkill]);
  });
});
