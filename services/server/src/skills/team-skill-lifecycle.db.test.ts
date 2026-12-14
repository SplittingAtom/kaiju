import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-996: Workspace admins Archive, Unarchive and Rename a team skill (audited), and after a
 * promotion of it is approved, Replace the team copy with the Catalog version (archive it, install
 * the Catalog skill with the same access, tracking the latest). Archiving or renaming frees the
 * name, so a Default-tagged Catalog skill of that name installs there at once, as the Default sync
 * would have. A name_clash refusal points at Archive and Rename. Team admins only.
 */
let h: Harness;
const team = { a: randomUUID(), b: randomUUID(), c: randomUUID(), d: randomUUID() };
const ids = { site: "", admin: "", member: "" };
const as = {} as Record<"admin" | "member", TestBrowser>;
const own = { a: "", b: "", c: "", d: "", other: "" };
let catalog = "";
let v110 = "";

async function teamSkill(teamId: string, slug: string, access = "available"): Promise<string> {
  const r = await h.admin.query<{ id: string }>(
    `INSERT INTO team_skills (team_id, owner_user_id, slug, description, latest_version, access,
       offer_to_all)
     VALUES ($1, $2, $3, 'Lake SQL.', 1, $4::skill_access, $4 = 'default_on') RETURNING id`,
    [teamId, ids.admin, slug, access],
  );
  return r.rows[0]?.id as string;
}

const skillRow = async (teamId: string, id: string) =>
  (
    await h.admin.query<{ slug: string; access: string; archived: boolean }>(
      `SELECT slug, access::text AS access, archived_at IS NOT NULL AS archived
         FROM team_skills WHERE team_id = $1 AND id = $2`,
      [teamId, id],
    )
  ).rows[0];

const skillInstallOf = async (teamId: string) =>
  (
    await h.admin.query<{ semver: string; pin_mode: string; access: string; origin: string }>(
      `SELECT v.semver, i.pin_mode::text AS pin_mode, i.access::text AS access,
              i.origin::text AS origin
         FROM team_skill_installs i JOIN registry_versions v ON v.id = i.version_id
        WHERE i.team_id = $1 AND i.skill_id = $2`,
      [teamId, catalog],
    )
  ).rows[0];

const audits = async (action: string, teamId: string) =>
  (
    await h.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE action = $1 AND team_id = $2 ORDER BY seq`,
      [action, teamId],
    )
  ).rows.map((r) => r.target);

/** The admin and the member act in `teamId`. */
async function actIn(teamId: string) {
  for (const who of ["admin", "member"] as const) {
    expect((await as[who].put("/v1/me/teams/active", { teamId })).status).toBe(200);
    as[who].team = teamId;
  }
}

beforeAll(async () => {
  h = await openHarness();
  ids.site = await h.createUser("site@lifecycle.test", "admin");
  ids.admin = await h.createUser("admin@lifecycle.test");
  ids.member = await h.createUser("member@lifecycle.test");
  for (const [slug, id] of Object.entries(team)) {
    await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, $2)`, [
      id,
      `lc-${slug}`,
    ]);
    await h.admin.query(
      `INSERT INTO team_members (team_id, user_id, role)
       VALUES ($1, $2, 'team_admin'), ($1, $3, 'member')`,
      [id, ids.admin, ids.member],
    );
  }
  own.a = await teamSkill(team.a, "lake-sql", "default_on");
  own.b = await teamSkill(team.b, "lake-sql", "required");
  own.c = await teamSkill(team.c, "lake-sql");
  own.other = await teamSkill(team.c, "taken-name");
  // Team A's skill was promoted and approved: the Catalog's lake-sql, tagged Default.
  const s = await h.admin.query<{ id: string }>(
    `INSERT INTO registry_skills (name, summary) VALUES ('lake-sql', 'Lake SQL.') RETURNING id`,
  );
  catalog = s.rows[0]?.id as string;
  const source = JSON.stringify({ scope: "team", teamId: team.a, skillId: own.a, version: 1 });
  for (const [seq, semver] of [
    [1, "1.0.0"],
    [2, "1.1.0"],
  ] as const) {
    const v = await h.admin.query<{ id: string }>(
      `INSERT INTO registry_versions (skill_id, semver, seq, runtime_hash, package_hash, manifest,
         provenance, source, scan, verdict, state, submitted_by, reviewed_by, approved_at)
       VALUES ($1, $2, $3, repeat($4, 64), repeat($4, 64), '{}', '{}', $5::jsonb, '{}', 'pass',
         'approved', $6, $7, now()) RETURNING id`,
      [catalog, semver, seq, String(seq), source, ids.admin, ids.site],
    );
    if (semver === "1.1.0") v110 = v.rows[0]?.id as string;
  }
  await h.admin.query(
    `INSERT INTO registry_skill_tags (skill_id, tag_id, added_by)
     SELECT $1, id, $2 FROM registry_tags WHERE kind = 'system' AND name = 'default'`,
    [catalog, ids.site],
  );
  await h.admin.query(
    `INSERT INTO skill_default_syncs (skill_id, kind, major, version_id, requested_by, status,
       started_at, finished_at)
     VALUES ($1, 'add', 1, $2, $3, 'done', now(), now())`,
    [catalog, v110, ids.site],
  );
  as.admin = await h.signIn("admin@lifecycle.test");
  as.member = await h.signIn("member@lifecycle.test");
});

afterAll(async () => {
  await h?.close();
});

describe("team skill lifecycle (KOBE-996)", () => {
  it("is for Workspace admins only", async () => {
    await actIn(team.a);
    for (const [method, path, body] of [
      ["POST", `/v1/skills/${own.a}/archive`, {}],
      ["POST", `/v1/skills/${own.a}/unarchive`, {}],
      ["PUT", `/v1/skills/${own.a}/name`, { name: "lake-sql-2" }],
      ["POST", `/v1/skills/${own.a}/replace-with-catalog`, {}],
      ["GET", `/v1/skills/${own.a}/catalog-copy`, undefined],
    ] as const) {
      const res = await as.member.request(method, path, body);
      expect([path, res.status]).toEqual([path, 403]);
    }
    expect((await skillRow(team.a, own.a))?.archived).toBe(false);
  });

  it("points a name_clash refusal at Archive and Rename", async () => {
    await actIn(team.a);
    const res = await as.admin.put(`/v1/team/skills/installs/${catalog}`, {
      version: "1.1.0",
      pinMode: "latest",
      access: "available",
    });
    expect([res.status, res.json.code]).toEqual([409, "name_clash"]);
    expect(res.json.message).toMatch(/Archive or Rename/);
  });

  it("offers the Catalog copy of a promoted skill and replaces the team copy with it", async () => {
    await actIn(team.a);
    const copy = await as.admin.get(`/v1/skills/${own.a}/catalog-copy`);
    expect(copy.status, JSON.stringify(copy.json)).toBe(200);
    expect(copy.json.catalogCopy).toEqual({ skillId: catalog, name: "lake-sql", semver: "1.1.0" });
    const res = await as.admin.post(`/v1/skills/${own.a}/replace-with-catalog`, {});
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    // The archived copy keeps its access, for an Unarchive to restore.
    expect(await skillRow(team.a, own.a)).toEqual({
      slug: "lake-sql",
      access: "default_on",
      archived: true,
    });
    // Same access as the team copy had, tracking the latest.
    expect(await skillInstallOf(team.a)).toEqual({
      semver: "1.1.0",
      pin_mode: "latest",
      access: "default_on",
      origin: "team",
    });
    expect(await audits("skill.team.replaced", team.a)).toEqual([
      expect.objectContaining({ skillId: own.a, slug: "lake-sql", catalogSkillId: catalog }),
    ]);
    // Done: the Catalog skill is installed, so nothing is left to replace; the copy can't come
    // back over the install.
    expect((await as.admin.get(`/v1/skills/${own.a}/catalog-copy`)).json.catalogCopy).toBeNull();
    const back = await as.admin.post(`/v1/skills/${own.a}/unarchive`, {});
    expect([back.status, back.json.code]).toEqual([409, "name_clash"]);
  });

  it("archives and unarchives; archiving installs the Default of that name", async () => {
    await actIn(team.b);
    const before = await as.admin.get(`/v1/skills/${own.b}/catalog-copy`);
    expect(before.json.catalogCopy).toBeNull();
    // What the confirmation tells the admin first: the Default that takes the name.
    expect(before.json.freedNameDefault).toEqual({ name: "lake-sql", semver: "1.1.0" });
    const res = await as.admin.post(`/v1/skills/${own.b}/archive`, {});
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json.defaultSkillInstalled).toEqual({ name: "lake-sql", semver: "1.1.0" });
    expect((await skillRow(team.b, own.b))?.archived).toBe(true);
    expect(await skillInstallOf(team.b)).toMatchObject({
      semver: "1.1.0",
      origin: "default_tag",
      access: "default_on",
    });
    expect(await audits("skill.team.archived", team.b)).toEqual([
      expect.objectContaining({ skillId: own.b, slug: "lake-sql" }),
    ]);
    expect((await as.admin.post(`/v1/skills/${own.b}/archive`, {})).status).toBe(404);
    // The installed Default holds the name: Rename first, then it comes back.
    const clash = await as.admin.post(`/v1/skills/${own.b}/unarchive`, {});
    expect([clash.status, clash.json.code]).toEqual([409, "name_clash"]);
    const renamed = await as.admin.put(`/v1/skills/${own.b}/name`, { name: "lake-sql-old" });
    expect(renamed.status, JSON.stringify(renamed.json)).toBe(200);
    const back = await as.admin.post(`/v1/skills/${own.b}/unarchive`, {});
    expect(back.status, JSON.stringify(back.json)).toBe(200);
    // Back with the access it had before it was archived.
    expect(await skillRow(team.b, own.b)).toEqual({
      slug: "lake-sql-old",
      access: "required",
      archived: false,
    });
    expect(await audits("skill.team.unarchived", team.b)).toHaveLength(1);
  });

  it("renames, refusing taken, installed and reserved names; the old name's Default installs", async () => {
    await actIn(team.c);
    const taken = await as.admin.put(`/v1/skills/${own.c}/name`, { name: "taken-name" });
    expect([taken.status, taken.json.code]).toEqual([409, "name_taken"]);
    const reserved = await as.admin.put(`/v1/skills/${own.c}/name`, { name: "kaiju-guide" });
    expect([reserved.status, reserved.json.code]).toEqual([409, "reserved_name"]);
    const bad = await as.admin.put(`/v1/skills/${own.c}/name`, { name: "Not A Name" });
    expect(bad.status).toBe(400);
    const res = await as.admin.put(`/v1/skills/${own.c}/name`, { name: "lake-sql-team" });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json.skill.slug).toBe("lake-sql-team");
    expect(res.json.defaultSkillInstalled).toEqual({ name: "lake-sql", semver: "1.1.0" });
    expect(await skillInstallOf(team.c)).toMatchObject({ origin: "default_tag" });
    expect(await audits("skill.team.renamed", team.c)).toEqual([
      expect.objectContaining({ skillId: own.c, from: "lake-sql", to: "lake-sql-team" }),
    ]);
    // Back onto an installed Catalog skill's name: refused.
    const installed = await as.admin.put(`/v1/skills/${own.c}/name`, { name: "lake-sql" });
    expect([installed.status, installed.json.code]).toEqual([409, "name_clash"]);
  });

  it("still offers Replace for an archived team skill whose promotion was approved", async () => {
    await actIn(team.d);
    own.d = await teamSkill(team.d, "lake-sql", "default_on");
    await h.admin.query(`UPDATE team_skills SET archived_at = now() WHERE team_id = $1`, [team.d]);
    const source = JSON.stringify({ scope: "team", teamId: team.d, skillId: own.d, version: 1 });
    await h.admin.query(
      `INSERT INTO registry_versions (skill_id, semver, seq, runtime_hash, package_hash, manifest,
         provenance, source, scan, verdict, state, submitted_by, reviewed_by, approved_at)
       VALUES ($1, '1.2.0', 3, repeat('3', 64), repeat('3', 64), '{}', '{}', $2::jsonb, '{}',
         'pass', 'approved', $3, $4, now())`,
      [catalog, source, ids.admin, ids.site],
    );
    const copy = await as.admin.get(`/v1/skills/${own.d}/catalog-copy`);
    expect(copy.json.catalogCopy).toEqual({ skillId: catalog, name: "lake-sql", semver: "1.2.0" });
    const res = await as.admin.post(`/v1/skills/${own.d}/replace-with-catalog`, {});
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(await skillInstallOf(team.d)).toMatchObject({
      semver: "1.2.0",
      pin_mode: "latest",
      access: "default_on",
    });
  });
});
