import { randomUUID } from "node:crypto";
import { strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RawBody, type TestBrowser, type TestResponse } from "../../testing/browser.js";
import { openHarness, type Harness } from "../../testing/harness.js";
import { MemoryObjects } from "../../testing/memory-objects.js";
import { runWithAuditContext } from "../../audit/context.js";
import { PostgresSkillStore } from "../skill-store.js";
import { applyBatch } from "./apply.js";

/**
 * Skills QuickSetup (KOBE-993): Setup mode (Site settings, 7 days, audited, runs out by itself),
 * and the grid's routes for a Site admin, including in a Workspace they are not a member of
 * (QS-1): its columns, the preview (scan, generated kaiju.skill.yaml, refusals) and Save (each
 * change applied and audited per Workspace as `quick_setup.change`; the Save stands for the Team
 * admin's and the Registry's approval, the scan still gates: Caution acknowledged, Block refused).
 */
const objects = new MemoryObjects();
const blobStore = { objects, prefix: "kaiju/" };
let h: Harness;
const own = randomUUID();
const foreign = randomUUID();
const ids = { site: "", member: "", builder: "" };
type Who = keyof typeof ids;
const as = {} as Record<Who, TestBrowser>;
const BASE = "/v1/site/skills/quick-setup";
const show = (r: TestResponse) => JSON.stringify(r.json);

const skillZip = (name: string, extra: Record<string, Uint8Array> = {}) =>
  new RawBody(
    zipSync({
      "SKILL.md": strToU8(
        `---\nname: ${name}\ndescription: Skill ${name} does a task.\n---\n# ${name}\nStep.\n`,
      ),
      ...extra,
    }),
    "application/zip",
  );

async function upload(who: Who, scope: "team" | "personal", name: string, extra = {}) {
  const r = await as[who].post(`/v1/skills?scope=${scope}`, skillZip(name, extra));
  expect(r.status, show(r)).toBe(201);
  return (r.json.skill?.id ?? r.json.id) as string;
}

const setMode = (on: boolean) => as.site.put("/v1/site/settings", { skillsSetupMode: on });
const preview = (body: unknown) => as.site.post(`${BASE}/preview`, body);
const apply = (body: unknown) => as.site.post(`${BASE}/apply`, body);

const audits = async (action: string) =>
  (
    await h.admin.query<{
      team_id: string | null;
      actor_kind: string;
      target: Record<string, unknown>;
    }>(`SELECT team_id, actor_kind, target FROM audit_log WHERE action = $1 ORDER BY seq`, [action])
  ).rows;

beforeAll(async () => {
  h = await openHarness({ blobs: blobStore });
  ids.site = await h.createUser("site@qs.test", "admin");
  ids.member = await h.createUser("member@qs.test");
  ids.builder = await h.createUser("builder@qs.test");
  await h.admin.query(
    `INSERT INTO teams (id, slug, name) VALUES ($1, 'qs-own', 'Own'), ($2, 'qs-foreign', 'Foreign')`,
    [own, foreign],
  );
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $3, 'team_admin'),
       ($2, $4, 'member'), ($2, $5, 'contributor')`,
    [own, foreign, ids.site, ids.member, ids.builder],
  );
  for (const who of Object.keys(ids) as Who[]) {
    as[who] = await h.signIn(`${who}@qs.test`);
    const team = who === "site" ? own : foreign;
    expect((await as[who].put("/v1/me/teams/active", { teamId: team })).status).toBe(200);
    as[who].team = team;
  }
}, 120_000);
afterAll(async () => {
  await h.close();
});

describe("Setup mode (QS-7)", () => {
  it("is off by default; Site admins only; on for 7 days, audited; routes refuse while off", async () => {
    expect((await as.site.get(`${BASE}/status`)).json).toEqual({ on: false, until: null });
    expect((await as.site.get(`${BASE}/teams`)).json.code).toBe("setup_mode_off");
    expect((await as.member.get(`${BASE}/status`)).status).toBe(403);
    expect((await as.member.put("/v1/site/settings", { skillsSetupMode: true })).status).toBe(403);
    const on = await setMode(true);
    expect(on.status, show(on)).toBe(200);
    expect(on.json.skillsSetupMode).toBe(true);
    const days = (Date.parse(on.json.skillsSetupModeUntil) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);
    expect((await as.site.get(`${BASE}/status`)).json.on).toBe(true);
    const [changed] = await audits("quick_setup.mode_changed");
    expect(changed?.target).toMatchObject({ on: true });
  });

  it("switches itself off once the 7 days ran out, audited once (system)", async () => {
    await h.admin.query(
      `UPDATE site_settings SET value = '2020-01-01T00:00:00.000Z' WHERE key = 'skills.setup_mode_until'`,
    );
    expect((await as.site.get(`${BASE}/status`)).json).toEqual({ on: false, until: null });
    expect((await as.site.get("/v1/site/settings")).json.skillsSetupMode).toBe(false);
    const expired = (await audits("quick_setup.mode_changed")).filter((a) => a.target.expired);
    expect(expired).toHaveLength(1);
    expect(expired[0]?.actor_kind).toBe("system");
    expect((await setMode(true)).json.skillsSetupMode).toBe(true);
  });
});

describe("the grid (QS-1, QS-2, QS-5)", () => {
  it("lists every Workspace, marking the ones the admin is not in", async () => {
    const teams = (await as.site.get(`${BASE}/teams`)).json.teams as {
      id: string;
      member: boolean;
    }[];
    expect(teams.find((t) => t.id === own)?.member).toBe(true);
    expect(teams.find((t) => t.id === foreign)?.member).toBe(false);
  });

  it("shows a foreign Workspace's skills, copies Mine there (approved, On by default)", async () => {
    const teamSkill = await upload("builder", "team", "foreign-notes");
    const mine = await upload("site", "personal", "site-helper");
    const cols = await as.site.get(`${BASE}/columns?teamId=${foreign}`);
    expect(cols.status, show(cols)).toBe(200);
    expect(cols.json.team.map((t: { name: string }) => t.name)).toContain("foreign-notes");
    expect(cols.json.mine.map((t: { name: string }) => t.name)).toContain("site-helper");
    const change = { id: "c1", op: "add", ref: { kind: "personal", skillId: mine }, to: "team" };
    const p = await preview({ teamId: foreign, changes: [change] });
    expect(p.json.changes[0]).toMatchObject({ verdict: "pass", refusal: null, from: "mine" });
    const r = await apply({ teamId: foreign, changes: [change] });
    expect(r.json.results[0], show(r)).toMatchObject({ ok: true, code: "copied" });
    const row = await h.admin.query<{ access: string; status: string }>(
      `SELECT s.access::text AS access, r.status::text AS status FROM team_skills s
         JOIN team_skill_reviews r ON r.team_id = s.team_id AND r.skill_id = s.id
        WHERE s.team_id = $1 AND s.slug = 'site-helper'`,
      [foreign],
    );
    expect(row.rows[0]).toEqual({ access: "default_on", status: "approved" });
    const [audit] = (await audits("quick_setup.change")).filter(
      (a) => a.target.name === "site-helper",
    );
    expect(audit).toMatchObject({
      team_id: foreign,
      target: { op: "copied", from: "mine", to: "team" },
    });
    expect(teamSkill).toBeTruthy();
  });

  it("publishes to the Catalog with a generated kaiju.skill.yaml, then installs it (QS-4)", async () => {
    const mine = await upload("site", "personal", "catalog-helper");
    const add = { id: "c1", op: "add", ref: { kind: "personal", skillId: mine }, to: "catalog" };
    const p = await preview({ changes: [add] });
    expect(p.json.changes[0].manifest).toEqual({
      generated: true,
      fields: {
        summary: "Skill catalog-helper does a task.",
        version: "1.0.0",
        license: "Proprietary",
        changelog: "Published via QuickSetup",
      },
    });
    const edited = { ...add, manifest: { ...p.json.changes[0].manifest.fields, license: "MIT" } };
    const r = await apply({ changes: [edited] });
    expect(r.json.results[0], show(r)).toMatchObject({ ok: true, code: "published" });
    const v = await h.admin.query<{
      id: string;
      skill_id: string;
      publisher: string;
      state: string;
      license: string;
    }>(
      `SELECT v.id, v.skill_id, v.publisher::text AS publisher, v.state::text AS state,
              v.manifest->>'license' AS license
         FROM registry_versions v JOIN registry_skills s ON s.id = v.skill_id
        WHERE s.name = 'catalog-helper'`,
    );
    expect(v.rows[0]).toMatchObject({ publisher: "site", state: "approved", license: "MIT" });
    const catalogId = v.rows[0]?.skill_id as string;
    const install = {
      id: "c2",
      op: "add",
      ref: { kind: "catalog", skillId: catalogId },
      to: "team",
    };
    const i = await apply({ teamId: foreign, changes: [install] });
    expect(i.json.results[0], show(i)).toMatchObject({ ok: true, code: "installed" });
    const row = await h.admin.query(
      `SELECT pin_mode::text AS pin, access::text AS access FROM team_skill_installs
        WHERE team_id = $1 AND skill_id = $2`,
      [foreign, catalogId],
    );
    expect(row.rows[0]).toEqual({ pin: "latest", access: "default_on" });
    // Again: the Catalog has that name now.
    expect((await preview({ changes: [add] })).json.changes[0].refusal.code).toBe("already_there");
  });

  it("moves a Workspace skill to Mine (copy + archive) and removes an install", async () => {
    const skill = await upload("builder", "team", "move-me");
    const cols = await as.site.get(`${BASE}/columns?teamId=${foreign}`);
    const install = cols.json.team.find(
      (t: { ref: { kind: string } }) => t.ref.kind === "team_install",
    );
    const r = await apply({
      teamId: foreign,
      changes: [
        { id: "m", op: "move", ref: { kind: "team_skill", skillId: skill }, to: "mine" },
        { id: "x", op: "remove", ref: install.ref },
      ],
    });
    expect(
      r.json.results.map((x: { code: string }) => x.code),
      show(r),
    ).toEqual(["copied", "removed"]);
    const archived = await h.admin.query(
      `SELECT archived_at IS NOT NULL AS archived FROM team_skills WHERE id = $1`,
      [skill],
    );
    expect(archived.rows[0]).toEqual({ archived: true });
    const personal = await h.admin.query(
      `SELECT 1 FROM personal_skills WHERE owner_user_id = $1 AND slug = 'move-me'`,
      [ids.site],
    );
    expect(personal.rows).toHaveLength(1);
    const moved = (await audits("quick_setup.change")).filter((a) => a.target.name === "move-me");
    expect(moved.map((a) => [a.team_id, a.target.op])).toEqual([
      [foreign, "copied"],
      [foreign, "archived"],
    ]);
  });
});

describe("the scan still gates (QS-3)", () => {
  it("Caution needs the acknowledged digest; Block is refused", async () => {
    const caution = await upload("site", "personal", "fetches-things", {
      "scripts/run.sh": strToU8("curl -s https://x.example\n"),
    });
    const block = await upload("site", "personal", "has-bytecode", {
      "tool.pyc": new Uint8Array([0x55, 0x0d, 0x0d, 0x0a]),
    });
    const c = { id: "c", op: "add", ref: { kind: "personal", skillId: caution }, to: "team" };
    const b = { id: "b", op: "add", ref: { kind: "personal", skillId: block }, to: "team" };
    const p = await preview({ teamId: foreign, changes: [c, b] });
    expect(p.json.changes[0]).toMatchObject({ verdict: "caution", refusal: null });
    expect(p.json.changes[1]).toMatchObject({ verdict: "block", refusal: { code: "scan_block" } });
    const digest = p.json.changes[0].findingsDigest as string;
    const refused = await apply({ teamId: foreign, changes: [c, b] });
    expect(refused.json.results.map((x: { code: string }) => x.code)).toEqual([
      "acknowledgement_required",
      "scan_block",
    ]);
    const done = await apply({ teamId: foreign, changes: [{ ...c, acknowledged: digest }] });
    expect(done.json.results[0], show(done)).toMatchObject({ ok: true, code: "copied" });
    const [audit] = (await audits("quick_setup.change")).filter(
      (a) => a.target.name === "fetches-things",
    );
    expect(audit?.target).toMatchObject({ verdict: "caution", findingsSha256: digest });
  });

  it("refuses everything once Setup mode is off", async () => {
    expect((await setMode(false)).json.skillsSetupMode).toBe(false);
    const r = await apply({
      changes: [{ id: "x", op: "remove", ref: { kind: "catalog", skillId: randomUUID() } }],
    });
    expect(r.status).toBe(409);
    expect((await as.site.get(`${BASE}/columns?teamId=${foreign}`)).json.code).toBe(
      "setup_mode_off",
    );
  });

  it("stops a batch whose Setup mode went off, also for changes outside a Workspace (M1)", async () => {
    const mine = await upload("site", "personal", "late-change");
    const store = new PostgresSkillStore(h.deps.database.db, blobStore);
    const deps = { db: h.deps.database.db, blobs: blobStore, store };
    const results = await runWithAuditContext(
      { actor: { kind: "user", id: ids.site }, ip: null, userAgent: null },
      () =>
        applyBatch(
          deps,
          { userId: ids.site, siteRole: "admin" },
          {
            changes: [
              { id: "a", op: "add", ref: { kind: "personal", skillId: mine }, to: "catalog" },
              { id: "b", op: "remove", ref: { kind: "catalog", skillId: randomUUID() } },
            ],
          },
        ),
    );
    expect(results.map((r) => r.code)).toEqual(["setup_mode_off", "setup_mode_off"]);
    const published = await h.admin.query(
      `SELECT 1 FROM registry_skills WHERE name = 'late-change'`,
    );
    expect(published.rows).toHaveLength(0);
  });
});
