import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTeam } from "@kaiju/db";
import type { TestBrowser } from "../testing/browser.js";
import { catalogSeed } from "../testing/catalog-seed.js";
import { openHarness, type Harness } from "../testing/harness.js";
import { frozenStates } from "./frozen.js";
import { approvedTeamSkills } from "./review.js";

/**
 * KOBE-992: Workspace admins delete (retire) a team skill and restore it within 30 days. Delete
 * archives it, takes it out of every list and run (frozen versions too), drops the members'
 * choices and its access, frees its name (DS-1) and keeps its versions; it is refused while a
 * promotion is open. Restore brings it back archived, refused after 30 days (DS-2) or while
 * another skill holds the name. Audited; team-scoped; Workspace admins only.
 */
let h: Harness;
const team = { a: randomUUID(), b: randomUUID() };
const ids = { admin: "", member: "" };
const as = {} as Record<"admin" | "member", TestBrowser>;

const row = async (id: string) =>
  (
    await h.admin.query<{
      slug: string;
      access: string;
      offer: boolean;
      archived: boolean;
      deleted: boolean;
    }>(
      `SELECT slug, access::text AS access, offer_to_all AS offer,
              archived_at IS NOT NULL AS archived, deleted_at IS NOT NULL AS deleted
         FROM team_skills WHERE id = $1`,
      [id],
    )
  ).rows[0];

const audits = async (action: string, teamId: string) =>
  (
    await h.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE action = $1 AND team_id = $2 ORDER BY seq`,
      [action, teamId],
    )
  ).rows.map((r) => r.target);

async function actIn(teamId: string) {
  for (const who of ["admin", "member"] as const) {
    expect((await as[who].put("/v1/me/teams/active", { teamId })).status).toBe(200);
    as[who].team = teamId;
  }
}

const seed = () => catalogSeed(() => h.admin);

async function skillWithVersions(teamId: string, slug: string, access = "available") {
  const id = await seed().teamSkill(teamId, ids.admin, slug, access);
  await seed().addVersion(teamId, ids.admin, id, slug, 1);
  await seed().addVersion(teamId, ids.admin, id, slug, 2);
  return id;
}

beforeAll(async () => {
  h = await openHarness();
  ids.admin = await h.createUser("admin@delete-skill.test");
  ids.member = await h.createUser("member@delete-skill.test");
  for (const [slug, id] of Object.entries(team)) {
    await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, $2)`, [
      id,
      `ds-${slug}`,
    ]);
    await h.admin.query(
      `INSERT INTO team_members (team_id, user_id, role)
       VALUES ($1, $2, 'team_admin'), ($1, $3, 'member')`,
      [id, ids.admin, ids.member],
    );
  }
  as.admin = await h.signIn("admin@delete-skill.test");
  as.member = await h.signIn("member@delete-skill.test");
});

afterAll(async () => {
  await h?.close();
});

describe("delete a Workspace skill (KOBE-992)", () => {
  it("is for Workspace admins only", async () => {
    const id = await skillWithVersions(team.a, "only-admins");
    await actIn(team.a);
    for (const [method, path] of [
      ["GET", `/v1/skills/${id}/delete-preview`],
      ["DELETE", `/v1/skills/${id}`],
      ["GET", `/v1/skills/deleted`],
      ["POST", `/v1/skills/deleted/${id}/restore`],
    ] as const) {
      const res = await as.member.request(method, path, method === "POST" ? {} : undefined);
      expect([path, res.status]).toEqual([path, 403]);
    }
    expect((await row(id))?.deleted).toBe(false);
  });

  it("previews the skill, its versions and who uses it", async () => {
    const id = await skillWithVersions(team.a, "preview-me", "default_on");
    await h.admin.query(
      `INSERT INTO member_skill_enablements (team_id, user_id, team_skill_id, enabled)
       VALUES ($1, $2, $3, false)`,
      [team.a, ids.member, id],
    );
    await actIn(team.a);
    const res = await as.admin.get(`/v1/skills/${id}/delete-preview`);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json).toMatchObject({
      slug: "preview-me",
      archived: false,
      access: "default_on",
      versions: ["0.2.0", "0.1.0"],
      membersOn: 0,
      membersOff: 1,
      promotionOpen: false,
      agents: [],
    });
  });

  it("deletes: archived, out of lists and runs, choices and access dropped, versions kept", async () => {
    const id = await skillWithVersions(team.a, "lake-query", "required");
    await h.admin.query(
      `INSERT INTO member_skill_enablements (team_id, user_id, team_skill_id, enabled)
       VALUES ($1, $2, $3, true)`,
      [team.a, ids.member, id],
    );
    const frozen = [{ name: "lake-query", skill_id: id, version: 2 }];
    const before = await withTeam(h.deps.database.db, team.a, async (tx) => ({
      approved: await approvedTeamSkills(tx, team.a, ["lake-query"]),
      frozen: await frozenStates(tx, team.a, frozen),
    }));
    expect(before.approved).toHaveLength(1);
    expect(before.frozen[0]?.state).toBe("approved");

    await actIn(team.a);
    const res = await as.admin.delete(`/v1/skills/${id}`);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(await row(id)).toEqual({
      slug: "lake-query",
      access: "available",
      offer: false,
      archived: true,
      deleted: true,
    });
    const choices = await h.admin.query(
      `SELECT 1 FROM member_skill_enablements WHERE team_skill_id = $1`,
      [id],
    );
    expect(choices.rows).toHaveLength(0);
    const versions = await h.admin.query(
      `SELECT 1 FROM team_skill_versions WHERE team_id = $1 AND skill_id = $2`,
      [team.a, id],
    );
    expect(versions.rows).toHaveLength(2);
    expect(await audits("skill.team.deleted", team.a)).toEqual([
      expect.objectContaining({
        skillId: id,
        slug: "lake-query",
        access: "required",
        wasArchived: false,
        memberChoicesDropped: 1,
      }),
    ]);

    // Out of every list and every run, frozen versions included.
    const list = await as.admin.get(`/v1/skills?scope=team`);
    expect(list.status).toBe(200);
    expect((list.json.skills as { id: string }[]).map((s) => s.id)).not.toContain(id);
    expect((await as.admin.get(`/v1/skills/${id}`)).status).toBe(404);
    const after = await withTeam(h.deps.database.db, team.a, async (tx) => ({
      approved: await approvedTeamSkills(tx, team.a, ["lake-query"]),
      frozen: await frozenStates(tx, team.a, frozen),
    }));
    expect(after.approved).toEqual([]);
    expect(after.frozen[0]?.state).toBe("not_approved");

    // Once only.
    expect((await as.admin.delete(`/v1/skills/${id}`)).status).toBe(404);
    expect((await as.admin.post(`/v1/skills/${id}/unarchive`, {})).status).toBe(404);

    const deleted = await as.admin.get(`/v1/skills/deleted`);
    expect(deleted.status).toBe(200);
    expect(deleted.json.skills).toEqual([
      expect.objectContaining({
        id,
        slug: "lake-query",
        latestSemver: "0.2.0",
        nameTaken: false,
      }),
    ]);
  });

  it("frees the name; Restore is refused while another skill holds it, then restores archived", async () => {
    const old = await skillWithVersions(team.b, "reuse-me");
    const other = await skillWithVersions(team.b, "other-skill");
    await actIn(team.b);
    expect((await as.admin.delete(`/v1/skills/${old}`)).status).toBe(200);
    // DS-1: the name is free at once for another skill.
    const renamed = await as.admin.put(`/v1/skills/${other}/name`, { name: "reuse-me" });
    expect(renamed.status, JSON.stringify(renamed.json)).toBe(200);
    const listed = await as.admin.get(`/v1/skills/deleted`);
    expect(listed.json.skills).toEqual([expect.objectContaining({ id: old, nameTaken: true })]);
    const refused = await as.admin.post(`/v1/skills/deleted/${old}/restore`, {});
    expect([refused.status, refused.json.code]).toEqual([409, "name_taken"]);
    expect(refused.json.message).toMatch(/rename or delete that one first/);

    expect((await as.admin.put(`/v1/skills/${other}/name`, { name: "other-skill" })).status).toBe(
      200,
    );
    const back = await as.admin.post(`/v1/skills/deleted/${old}/restore`, {});
    expect(back.status, JSON.stringify(back.json)).toBe(200);
    expect(back.json.skill).toMatchObject({ id: old, slug: "reuse-me" });
    expect(await row(old)).toMatchObject({ archived: true, deleted: false });
    expect(await audits("skill.team.restored", team.b)).toEqual([
      { skillId: old, slug: "reuse-me" },
    ]);
    // Unarchive then puts it back in use.
    expect((await as.admin.post(`/v1/skills/${old}/unarchive`, {})).status).toBe(200);
    expect((await as.admin.get(`/v1/skills/deleted`)).json.skills).toEqual([]);
  });

  it("lets two deleted skills share a name; restoring one takes it back", async () => {
    const first = await skillWithVersions(team.b, "twice");
    await actIn(team.b);
    expect((await as.admin.delete(`/v1/skills/${first}`)).status).toBe(200);
    const second = await skillWithVersions(team.b, "twice");
    expect((await as.admin.delete(`/v1/skills/${second}`)).status).toBe(200);
    const listed = (await as.admin.get(`/v1/skills/deleted`)).json.skills as { slug: string }[];
    expect(listed.filter((s) => s.slug === "twice")).toHaveLength(2);
    // Restoring one takes the name back; the other is then refused.
    expect((await as.admin.post(`/v1/skills/deleted/${first}/restore`, {})).status).toBe(200);
    const refused = await as.admin.post(`/v1/skills/deleted/${second}/restore`, {});
    expect(refused.json.code).toBe("name_taken");
  });

  it("refuses while a promotion is open, in the team's queue or the Site Registry", async () => {
    const id = await skillWithVersions(team.a, "promoting");
    await actIn(team.a);
    const req = await h.admin.query<{ id: string }>(
      `INSERT INTO skill_promotion_requests (team_id, skill_id, version, semver, package_hash,
         requested_by)
       VALUES ($1, $2, 2, '0.2.0', repeat('a', 64), $3) RETURNING id`,
      [team.a, id, ids.member],
    );
    const preview = await as.admin.get(`/v1/skills/${id}/delete-preview`);
    expect(preview.json.promotionOpen).toBe(true);
    const refused = await as.admin.delete(`/v1/skills/${id}`);
    expect([refused.status, refused.json.code]).toEqual([409, "promotion_open"]);
    await h.admin.query(
      `UPDATE skill_promotion_requests SET state = 'cancelled', decided_at = now(), decided_by = $2
        WHERE id = $1`,
      [req.rows[0]?.id, ids.admin],
    );
    const s = await h.admin.query<{ id: string }>(
      `INSERT INTO registry_skills (name, summary) VALUES ('promoting', 'P.') RETURNING id`,
    );
    const source = JSON.stringify({ scope: "team", teamId: team.a, skillId: id, version: 2 });
    const v = await h.admin.query<{ id: string }>(
      `INSERT INTO registry_versions (skill_id, semver, seq, runtime_hash, package_hash, manifest,
         provenance, source, scan, verdict, state, submitted_by)
       VALUES ($1, '0.2.0', 1, repeat('b', 64), repeat('b', 64), '{}', '{}', $2::jsonb, '{}',
         'pass', 'in_review', $3) RETURNING id`,
      [s.rows[0]?.id, source, ids.member],
    );
    expect((await as.admin.delete(`/v1/skills/${id}`)).json.code).toBe("promotion_open");
    await h.admin.query(`UPDATE registry_versions SET state = 'retracted' WHERE id = $1`, [
      v.rows[0]?.id,
    ]);
    expect((await as.admin.delete(`/v1/skills/${id}`)).status).toBe(200);
  });

  it("retires for good after 30 days", async () => {
    const id = await skillWithVersions(team.a, "too-old");
    await actIn(team.a);
    expect((await as.admin.delete(`/v1/skills/${id}`)).status).toBe(200);
    await h.admin.query(
      `UPDATE team_skills SET deleted_at = now() - interval '31 days' WHERE id = $1`,
      [id],
    );
    const listed = (await as.admin.get(`/v1/skills/deleted`)).json.skills as { id: string }[];
    expect(listed.map((s) => s.id)).not.toContain(id);
    const res = await as.admin.post(`/v1/skills/deleted/${id}/restore`, {});
    expect([res.status, res.json.code]).toEqual([409, "restore_expired"]);
    expect(await row(id)).toMatchObject({ deleted: true });
  });

  it("is scoped to the team", async () => {
    const id = await skillWithVersions(team.a, "a-only");
    await actIn(team.b);
    expect((await as.admin.delete(`/v1/skills/${id}`)).status).toBe(404);
    expect((await as.admin.get(`/v1/skills/${id}/delete-preview`)).status).toBe(404);
    await actIn(team.a);
    expect((await as.admin.delete(`/v1/skills/${id}`)).status).toBe(200);
    await actIn(team.b);
    const listed = (await as.admin.get(`/v1/skills/deleted`)).json.skills as { id: string }[];
    expect(listed.map((s) => s.id)).not.toContain(id);
    expect((await as.admin.post(`/v1/skills/deleted/${id}/restore`, {})).status).toBe(404);
    expect(await row(id)).toMatchObject({ deleted: true });
  });
});
