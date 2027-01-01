import { strToU8 } from "fflate";
import type { SkillRepoUpdateResult, SkillRepoView } from "@kaiju/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SkillsRepoFixture, skillFiles, under, type Files } from "../../testing/skills-repo.js";
import { ensureObject, seedKaijuSkills } from "../kaiju-seed.js";
import { sha256Hex } from "../storage.js";
import { canonicalZip } from "@kaiju/protocol";

/** KOBE-1189: Update publishes what the admin was shown, and nothing happens without it. */
const f = new SkillsRepoFixture();
const quiet = { info() {}, warn() {}, error() {} };
const CATALOG = "/v1/site/skills/catalog-skills";

/** What the server image ships, before the repository moves on. */
const SHIPPED: Record<string, Files> = {
  plans: skillFiles("plans", "1.0.0"),
  quiet: skillFiles("quiet", "1.0.0"),
  major: skillFiles("major", "1.0.0"),
  edited: skillFiles("edited", "1.0.0"),
  listed: skillFiles("listed", "1.0.0"),
};
let commit = "";

const ship = async (skills: Record<string, Files> = SHIPPED) =>
  seedKaijuSkills({
    db: f.h.deps.database.db,
    blobs: f.blobs,
    log: quiet,
    packages: await f.packages(skills),
  });

const entry = (repo: SkillRepoView, name: string) => {
  const e = repo.skills.find((s) => s.name === name);
  if (!e?.packageHash) throw new Error(`${name} is not offered`);
  return { id: e.id, packageHash: e.packageHash };
};
async function update(repo: SkillRepoView, ...items: { id: string; packageHash: string }[]) {
  const res = await f.admin.post(`/v1/site/skill-repos/${repo.id}/update`, { skills: items });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json.results as SkillRepoUpdateResult[];
}
const updateNamed = async (...names: string[]) => {
  const repo = await f.site();
  const results = await update(repo, ...names.map((n) => entry(repo, n)));
  return Object.fromEntries(results.map((r) => [r.name, r.outcome]));
};

interface Version extends Record<string, unknown> {
  semver: string;
  package_hash: string;
  source: Record<string, unknown>;
}
const versions = async (name: string) =>
  (
    await f.h.admin.query<Version>(
      `SELECT v.semver, v.package_hash, v.source FROM registry_versions v
         JOIN registry_skills s ON s.id = v.skill_id WHERE s.name = $1 ORDER BY v.seq`,
      [name],
    )
  ).rows;
const semvers = async (name: string) => (await versions(name)).map((v) => v.semver);
const skillId = async (name: string) =>
  (await f.h.admin.query<{ id: string }>(`SELECT id FROM registry_skills WHERE name = $1`, [name]))
    .rows[0]?.id as string;
/** The Default syncs queued for the skill's version. */
const syncs = async (name: string, semver: string) =>
  (
    await f.h.admin.query(
      `SELECT d.kind::text FROM skill_default_syncs d JOIN registry_versions v ON v.id = d.version_id
         JOIN registry_skills s ON s.id = v.skill_id WHERE s.name = $1 AND v.semver = $2`,
      [name, semver],
    )
  ).rows.length;
const tagged = async (name: string) =>
  (
    await f.h.admin.query(
      `SELECT 1 FROM registry_skill_tags t JOIN registry_skills s ON s.id = t.skill_id
        WHERE s.name = $1`,
      [name],
    )
  ).rows.length;
const everything = async () =>
  (
    await f.h.admin.query(
      `SELECT (SELECT count(*) FROM registry_skills) AS skills,
              (SELECT count(*) FROM registry_versions) AS versions,
              (SELECT count(*) FROM registry_skill_tags) AS tags,
              (SELECT count(*) FROM skill_default_syncs) AS syncs,
              (SELECT count(*) FROM team_skill_installs) AS installs`,
    )
  ).rows[0];

beforeAll(async () => {
  await f.open();
  await ship();
  // A Site admin took the Default tag off one and edited another.
  await f.h.admin.query(
    `DELETE FROM registry_skill_tags WHERE skill_id = (SELECT id FROM registry_skills WHERE name = 'quiet')`,
  );
  await f.h.admin.query(
    `UPDATE registry_skills SET detached_at = now(), detached_from_version = '1.0.0',
        detached_by = (SELECT id FROM users WHERE email = 'admin@repos.test') WHERE name = 'edited'`,
  );
  await f.pointAt("site");
  commit = f.push("site", {
    ...under("plans", skillFiles("plans", "1.1.0", "Better.")),
    ...under("quiet", skillFiles("quiet", "1.1.0")),
    ...under("major", skillFiles("major", "2.0.0")),
    ...under("edited", skillFiles("edited", "1.1.0", "Kaiju's words.")),
    ...under("listed", skillFiles("listed", "1.1.0", "Listed.")),
    ...under("fresh", skillFiles("fresh", "1.0.0")),
    ...under("second", skillFiles("second", "1.0.0")),
  });
});
afterAll(() => f.close());

describe("Update (KOBE-1189)", () => {
  it("changes nothing until a Site admin presses it (ac-1)", async () => {
    const before = await everything();
    const repo = await f.checkNow();
    expect(repo.error).toBeNull();
    expect(await everything()).toEqual(before);
    const url = `/v1/site/skill-repos/${repo.id}/update`;
    const body = { skills: [entry(repo, "plans")] };
    expect((await f.member.post(url, body)).status).toBe(403);
    expect((await f.admin.post(url, { skills: [] })).status).toBe(400);
    expect(
      (await f.admin.post(url, { skills: [entry(repo, "plans"), entry(repo, "plans")] })).status,
    ).toBe(400);
    expect(await everything()).toEqual(before);
  });

  it("shows what would change, file by file", async () => {
    const repo = await f.site();
    const at = (name: string) => `/v1/site/skill-repos/${repo.id}/skills/${entry(repo, name).id}`;
    const diff = await f.admin.get(`${at("plans")}/diff`);
    expect(diff.json).toMatchObject({ against: { semver: "1.0.0" }, changedFiles: 2 });
    expect(JSON.stringify(diff.json)).toContain("+Better.");
    expect((await f.admin.get(`${at("plans")}/diff?path=SKILL.md`)).json).toMatchObject({
      path: "SKILL.md",
      status: "changed",
    });
    expect((await f.admin.get(`${at("fresh")}/diff`)).json).toMatchObject({ against: null });
    const file = await f.admin.get(`${at("plans")}/file?path=SKILL.md`);
    expect(file.json.text).toContain("Better.");
    expect((await f.admin.get(`${at("plans")}/file?path=nope`)).status).toBe(404);
    expect((await f.member.get(`${at("plans")}/diff`)).status).toBe(403);
  });

  it("publishes the files and the commit shown, one or several at a time (ac-2)", async () => {
    const shown = await f.site();
    expect(await updateNamed("plans", "fresh")).toEqual({ plans: "updated", fresh: "updated" });
    expect(await versions("plans")).toMatchObject([
      { semver: "1.0.0" },
      {
        semver: "1.1.0",
        package_hash: entry(shown, "plans").packageHash,
        source: { publisher: "kaiju", skillsRepo: { commit } },
      },
    ]);
    // As a release's would be: a sync to the Workspaces, and a new skill is a Site default.
    expect(await syncs("plans", "1.1.0")).toBe(1);
    expect(await tagged("fresh")).toBe(1);
    expect(await syncs("fresh", "1.0.0")).toBe(1);
    expect(await f.audits("skill.repo.skill_updated")).toMatchObject([
      { name: "plans", semver: "1.1.0", commit, created: false },
      { name: "fresh", semver: "1.0.0", commit, created: true },
    ]);
    const now = await f.site();
    expect(now.skills.filter((s) => ["plans", "fresh"].includes(s.name))).toMatchObject([
      { state: "unchanged" },
      { state: "unchanged" },
    ]);
  });

  it("refuses a package that is no longer the one shown (ac-2)", async () => {
    const shown = await f.site();
    f.push("site", {
      ...under("plans", skillFiles("plans", "1.1.0", "Better.")),
      ...under("quiet", skillFiles("quiet", "1.1.0")),
      ...under("major", skillFiles("major", "2.0.0")),
      ...under("edited", skillFiles("edited", "1.1.0", "Kaiju's words.")),
      ...under("listed", skillFiles("listed", "1.1.0", "Listed.")),
      ...under("fresh", skillFiles("fresh", "1.0.0")),
      ...under("second", skillFiles("second", "1.0.0", "Other words.")),
    });
    await f.checkNow();
    const [r] = await update(shown, entry(shown, "second"));
    expect(r).toMatchObject({ outcome: "changed" });
    expect(await semvers("second")).toEqual([]);
  });

  it("treats tags, majors and Site edits as a release does (ac-4)", async () => {
    expect(await updateNamed("quiet", "major", "edited")).toEqual({
      quiet: "updated",
      major: "updated",
      edited: "edited_here",
    });
    // No Default tag: no sync, and the tag stays off.
    expect(await syncs("quiet", "1.1.0")).toBe(0);
    expect(await tagged("quiet")).toBe(0);
    // A new major waits for the admin to raise the Default.
    expect(await syncs("major", "2.0.0")).toBe(0);
    expect(await semvers("edited")).toEqual(["1.0.0"]);
  });

  it("never publishes what the scanner blocks or the Site blocklisted (ac-3)", async () => {
    const repo = await f.site();
    // Kept before the rule that blocks it existed: the scan at publishing decides.
    const bad = canonicalZip(
      new Map(
        Object.entries({ ...skillFiles("second", "1.0.0"), "lib/mod.pyc": "\u0000c" }).map(
          ([at, text]) => [at, strToU8(text)],
        ),
      ),
    );
    const hash = sha256Hex(bad);
    await f.h.admin.query(
      `UPDATE skill_repo_entries SET package_hash = $1, package_storage_key = $2,
         package_size_bytes = $3 WHERE name = 'second'`,
      [hash, await ensureObject(f.blobs, bad, hash), bad.length],
    );
    const [blocked] = await update(repo, { id: entry(repo, "second").id, packageHash: hash });
    expect(blocked).toMatchObject({ outcome: "blocked" });
    expect(await semvers("second")).toEqual([]);

    await f.h.admin.query(
      `INSERT INTO skill_blocklist (content_hash, reason, added_by)
       SELECT $1, 'Ours.', id FROM users WHERE email = 'admin@repos.test'`,
      [entry(repo, "listed").packageHash],
    );
    expect(await updateNamed("listed")).toEqual({ listed: "blocklisted" });
    expect(await semvers("listed")).toEqual(["1.0.0"]);
  });

  it("a later start with an older copy never moves a skill back (ac-5)", async () => {
    const before = await everything();
    const again = await ship();
    expect(again.map((r) => r.action)).not.toContain("published");
    // A release in between: above the image's first copy, below what Update brought in.
    const [r] = await ship({ plans: skillFiles("plans", "1.0.5") });
    expect(r).toMatchObject({ action: "refused", reason: "version_not_newer" });
    expect(await semvers("plans")).toEqual(["1.0.0", "1.1.0"]);
    expect(await everything()).toEqual(before);
  });

  it("tells an edited skill of the repository's version, and resets to exactly it (ac-4)", async () => {
    const id = await skillId("edited");
    const view = async () => (await f.admin.get(`${CATALOG}/${id}`)).json.kaiju;
    expect(await view()).toMatchObject({ shippedVersion: "1.1.0", updateAvailable: true });
    // A start with the image's older copy does not take that back.
    await ship({ edited: skillFiles("edited", "1.0.0") });
    expect(await view()).toMatchObject({ shippedVersion: "1.1.0" });
    const compared = await f.admin.get(`${CATALOG}/${id}/kaiju/compare`);
    expect(compared.status, JSON.stringify(compared.json)).toBe(200);
    const { shipped } = compared.json as { shipped: { semver: string; packageHash: string } };
    expect(shipped.semver).toBe("1.1.0");
    const reset = (packageHash: string) =>
      f.admin.post(`${CATALOG}/${id}/kaiju/reset`, { packageHash });
    const stale = await reset("0".repeat(64));
    expect([stale.status, stale.json.code]).toEqual([409, "shipped_changed"]);
    expect(await view()).toMatchObject({ detached: true });
    const done = await reset(shipped.packageHash);
    expect(done.json).toMatchObject({ shippedSemver: "1.1.0", seed: { action: "published" } });
    expect((await versions("edited")).at(-1)).toMatchObject({
      semver: "1.1.0",
      package_hash: shipped.packageHash,
      source: { skillsRepo: {} },
    });
  });

  it("updates nothing from a repository that is off", async () => {
    const repo = await f.site();
    await f.patch({ enabled: false });
    const res = await f.admin.post(`/v1/site/skill-repos/${repo.id}/update`, {
      skills: [{ id: repo.skills[0]?.id, packageHash: "0".repeat(64) }],
    });
    expect([res.status, res.json.code]).toEqual([409, "repo_off"]);
  });
});
