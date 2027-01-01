import { execFileSync } from "node:child_process";
import path from "node:path";
import { strToU8, zipSync } from "fflate";
import type { SkillRepoView, TopicRepoChanges } from "@kaiju/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  SKILLS_CREDS,
  SKILLS_ORIGIN,
  SkillsRepoFixture,
  skillFiles,
} from "../../testing/skills-repo.js";
import { validateZipBundle } from "../bundle.js";
import { ensureObject } from "../kaiju-seed.js";
import { sha256Hex } from "../storage.js";

/** KOBE-1197: a topic tag whose skills Kaiju backs up to a repository. */
const f = new SkillsRepoFixture();
const TAGS = "/v1/site/skills";
const REPOS = "/v1/site/skill-repos";
const skillIds: Record<string, string> = {};
let adminId = "";

/** A published Catalog version, as the review flow leaves it. */
async function publish(name: string, semver: string, state = "approved"): Promise<void> {
  const sql = f.h.admin;
  const skill = await sql.query<{ id: string }>(
    `INSERT INTO registry_skills (name, summary) VALUES ($1, 'S.')
     ON CONFLICT (name) DO UPDATE SET name = excluded.name RETURNING id`,
    [name],
  );
  const id = skill.rows[0]?.id as string;
  skillIds[name] = id;
  const files = skillFiles(name, semver, `Version ${semver}.`);
  const valid = validateZipBundle(
    zipSync(Object.fromEntries(Object.entries(files).map(([at, text]) => [at, strToU8(text)]))),
  );
  if (!valid.ok) throw new Error(valid.error.message);
  const b = valid.value;
  const runtimeHash = sha256Hex(b.zip);
  const runtimeKey = await ensureObject(f.blobs, b.zip, runtimeHash);
  const packageKey = b.packageZip ? await ensureObject(f.blobs, b.packageZip, b.packageHash) : null;
  await sql.query(
    `INSERT INTO registry_versions (skill_id, semver, seq, runtime_hash, package_hash,
       runtime_storage_key, runtime_size_bytes, package_storage_key, manifest, provenance, source,
       scan, verdict, submitted_by, state, reviewed_by, approved_at)
     VALUES ($1, $2, (SELECT count(*) + 1 FROM registry_versions WHERE skill_id = $1), $3, $4, $5,
       $6, $7, '{}', '{}', '{}', '{"findings": []}', 'pass', $8, $9::registry_version_state,
       CASE WHEN $9 = 'approved' THEN $8::uuid END, CASE WHEN $9 = 'approved' THEN now() END)`,
    [id, semver, runtimeHash, b.packageHash, runtimeKey, b.zip.length, packageKey, adminId, state],
  );
}

const setState = (name: string, semver: string, state: string) =>
  f.h.admin.query(
    `UPDATE registry_versions SET state = $3::registry_version_state
      WHERE skill_id = $1 AND semver = $2`,
    [skillIds[name], semver, state],
  );
const setTags = async (name: string, topic: string[]) => {
  const res = await f.admin.put(`${TAGS}/catalog/${skillIds[name]}/tags`, { system: [], topic });
  expect(res.status).toBe(200);
};
const bare = (repo: string, ...args: string[]) =>
  execFileSync("git", ["--git-dir", path.join(f.git.root, `${repo}.git`), ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
const lines = (text: string) => (text === "" ? [] : text.split("\n"));
const folders = (repo: string) => lines(bare(repo, "ls-tree", "-d", "--name-only", "main:skills"));
const tags = (repo: string) => lines(bare(repo, "tag", "--list"));
const inFolder = (repo: string, name: string) =>
  /version: (\S+)/.exec(bare(repo, "show", `main:skills/${name}/kaiju.skill.yaml`))?.[1];
const index = (repo: string) => bare(repo, "show", "main:catalog.json");

async function sweep(tag = "team"): Promise<SkillRepoView> {
  await f.checker.sweep();
  return f.topicRepo(tag);
}

beforeAll(async () => {
  await f.open();
  const { rows } = await f.h.admin.query<{ id: string }>(
    `SELECT id FROM users WHERE email = 'admin@repos.test'`,
  );
  adminId = rows[0]?.id as string;
  for (const name of ["team", "other"]) await f.admin.post(`${TAGS}/tags`, { name });
  await publish("alpha", "1.0.0");
  await publish("alpha", "1.1.0");
  await publish("beta", "1.0.0");
  await publish("gamma", "1.0.0", "submitted");
  await publish("loose", "1.0.0");
  for (const name of ["alpha", "beta"]) await setTags(name, ["team"]);
  await f.h.admin.query(
    `INSERT INTO registry_skill_tags (skill_id, tag_id, added_by)
     SELECT $1, id, $2 FROM registry_tags WHERE name = 'team'`,
    [skillIds.gamma, adminId],
  );
});
afterAll(() => f.close());

describe("backing a topic tag up to its repository (KOBE-1197)", () => {
  it("pushes each tagged skill's current version, approved ones only (ac-1, ac-3)", async () => {
    const repo = await f.addTopicRepo("team", "team", "back_up");
    expect(repo).toMatchObject({
      direction: "back_up",
      active: false,
      error: null,
      checking: false,
      backup: { pushed: 2, pending: 0, failures: [], public: false, confirmPublic: false },
    });
    expect(folders("team")).toEqual(["alpha", "beta"]);
    expect(tags("team")).toEqual(["alpha/v1.1.0", "beta/v1.0.0"]);
    expect(await f.audits("skill.repo.pushed")).toHaveLength(2);
    // The tag is still set by hand, and nothing is pushed twice.
    const head = bare("team", "rev-parse", "main");
    await sweep();
    expect(bare("team", "rev-parse", "main")).toBe(head);
  });

  it("pushes every later version, and a newly tagged skill (ac-1)", async () => {
    await publish("alpha", "1.2.0");
    await publish("alpha", "1.3.0");
    await setTags("loose", ["team"]);
    expect((await sweep()).backup).toMatchObject({ pushed: 5, pending: 0 });
    expect(tags("team")).toEqual([
      "alpha/v1.1.0",
      "alpha/v1.2.0",
      "alpha/v1.3.0",
      "beta/v1.0.0",
      "loose/v1.0.0",
    ]);
    expect(inFolder("team", "alpha")).toBe("1.3.0");
  });

  it("removes an untagged skill in a new commit and brings it back (ac-2)", async () => {
    const before = bare("team", "rev-parse", "main");
    await setTags("loose", []);
    expect((await sweep()).backup).toMatchObject({ pushed: 4, pending: 0 });
    expect(folders("team")).toEqual(["alpha", "beta"]);
    expect(index("team")).not.toContain("loose");
    expect(bare("team", "rev-parse", "main~1")).toBe(before);
    expect(tags("team")).toContain("loose/v1.0.0");
    expect(await f.audits("skill.repo.push_removed")).toMatchObject([{ name: "loose" }]);
    await setTags("loose", ["team"]);
    await sweep();
    expect(folders("team")).toEqual(["alpha", "beta", "loose"]);
    expect(index("team")).toContain("loose");
  });

  it("takes withdrawn versions out: the older one returns, or the skill goes (ac-2)", async () => {
    await setState("alpha", "1.3.0", "withdrawn");
    await setState("beta", "1.0.0", "withdrawn");
    expect((await sweep()).backup).toMatchObject({ pending: 0, failures: [] });
    expect(folders("team")).toEqual(["alpha", "loose"]);
    expect(inFolder("team", "alpha")).toBe("1.2.0");
    expect(index("team")).not.toContain("1.3.0");
    const head = bare("team", "rev-parse", "main");
    await sweep();
    expect(bare("team", "rev-parse", "main")).toBe(head);
  });

  it("one version that can't be read does not hold up the rest, and retries (ac-5)", async () => {
    await publish("broken", "1.0.0");
    await publish("fine", "1.0.0");
    const { rows } = await f.h.admin.query<{ k: string }>(
      `SELECT COALESCE(package_storage_key, runtime_storage_key) AS k FROM registry_versions
        WHERE skill_id = $1`,
      [skillIds.broken],
    );
    const key = rows[0]?.k as string;
    const bytes = f.objects.objects.get(key);
    if (!bytes) throw new Error("no stored package");
    f.objects.objects.delete(key);
    for (const name of ["broken", "fine"]) await setTags(name, ["team"]);
    const repo = await sweep();
    expect(folders("team")).toEqual(["alpha", "fine", "loose"]);
    expect(repo.backup).toMatchObject({
      pending: 1,
      failures: [{ name: "broken", semver: "1.0.0", attempts: 1 }],
    });
    await sweep();
    expect((await f.topicRepo("team")).backup?.failures[0]?.attempts).toBe(1);
    expect(await f.audits("skill.repo.push_failed")).toHaveLength(1);
    f.objects.objects.set(key, bytes);
    // Try again does not wait for the back-off.
    expect((await f.checkTopic("team")).backup).toMatchObject({ pending: 0, failures: [] });
    expect(folders("team")).toContain("broken");
  });

  it("a repository it can't push to shows why, without the token, and retries (ac-5)", async () => {
    await publish("loose", "1.1.0");
    const { id } = await f.topicRepo("team");
    await f.admin.patch(`${REPOS}/${id}`, { token: "ghp_wrong-secret-token" });
    const repo = await sweep();
    expect(repo.error?.code).toBe("sign_in_refused");
    expect(JSON.stringify([repo, await f.audits("skill.repo.push_failed")])).not.toContain(
      "wrong-secret",
    );
    expect(repo.backup).toMatchObject({ pending: 1 });
    const res = await f.admin.patch(`${REPOS}/${id}`, { token: SKILLS_CREDS.token });
    expect(res.status).toBe(200);
    expect(await sweep()).toMatchObject({ error: null, backup: { pending: 0 } });
    expect(tags("team")).toContain("loose/v1.1.0");
  });

  it("gives its repository no other use, in any order", async () => {
    const url = `${SKILLS_ORIGIN}/team.git`;
    const { rows } = await f.h.admin.query(`SELECT id FROM registry_tags WHERE name = 'other'`);
    for (const direction of ["get", "back_up"]) {
      const res = await f.admin.post(REPOS, { tagId: rows[0].id, direction, url });
      expect([res.status, res.json.code]).toEqual([409, "is_backup"]);
    }
    const mirror = await f.admin.put(`${TAGS}/registry/mirror`, {
      url,
      branch: "main",
      enabled: true,
    });
    expect(mirror.status).toBe(409);
    const site = await f.admin.patch(`${REPOS}/${(await f.site()).id}`, { url });
    expect([site.status, site.json.code]).toEqual([409, "is_backup"]);
    const folder = await f.admin.post(REPOS, {
      tagId: rows[0].id,
      direction: "back_up",
      url: `${SKILLS_ORIGIN}/free.git`,
      folder: "elsewhere",
    });
    expect(folder.status).toBe(400);
  });

  it("can be read as a source with the same skills and versions (ac-4), once confirmed", async () => {
    const { id } = await f.topicRepo("team");
    expect((await f.member.patch(`${REPOS}/${id}`, { direction: "get" })).status).toBe(403);
    const turned = await f.admin.patch(`${REPOS}/${id}`, { direction: "get" });
    expect(turned.json.repo).toMatchObject({ direction: "get", active: false, backup: null });
    const repo = await sweep();
    expect(repo.error).toBeNull();
    const found = Object.fromEntries(repo.skills.map((s) => [s.name, [s.state, s.semver]]));
    expect(found).toEqual({
      alpha: ["unchanged", "1.2.0"],
      broken: ["unchanged", "1.0.0"],
      fine: ["unchanged", "1.0.0"],
      loose: ["unchanged", "1.1.0"],
    });
    const seen = (await f.admin.get(`${REPOS}/${id}/tag-changes`))
      .json as unknown as TopicRepoChanges;
    expect(seen.lose.map((s) => s.name)).toEqual(["beta", "gamma"]);
    await f.activate("team");
    const head = bare("team", "rev-parse", "main");
    // Back again: the tag is set by hand, and its skills are the Site's own.
    const back = await f.admin.patch(`${REPOS}/${id}`, { direction: "back_up" });
    expect(back.json.repo).toMatchObject({ direction: "back_up", active: false, skills: [] });
    expect((await sweep()).backup).toMatchObject({ pending: 0, failures: [] });
    expect(bare("team", "merge-base", "--is-ancestor", head, "main")).toBe("");
    await setTags("fine", []);
    await sweep();
    expect(folders("team")).not.toContain("fine");
    expect(await f.audits("skill.repo.direction_changed")).toMatchObject([
      { direction: "get" },
      { direction: "back_up" },
    ]);
  });

  it("sends nothing to a repository anyone can read until a Site admin says so", async () => {
    const open = f.newChecker((request) => f.client({ ...request, credentials: SKILLS_CREDS }));
    await setTags("fine", ["other"]);
    await f.addTopicRepo("other", "never", "back_up");
    const { id } = await f.topicRepo("other");
    f.git.repo("open");
    const url = `${SKILLS_ORIGIN}/open.git`;
    await f.admin.patch(`${REPOS}/${id}`, { url });
    await open.sweep();
    expect((await f.topicRepo("other")).backup).toMatchObject({
      pushed: 0,
      pending: 1,
      public: true,
      confirmPublic: true,
    });
    expect(bare("open", "for-each-ref")).toBe("");
    const confirm = `${REPOS}/${id}/confirm-public`;
    expect((await f.member.post(confirm, { url })).status).toBe(403);
    const stale = await f.admin.post(confirm, { url: `${SKILLS_ORIGIN}/never.git` });
    expect(stale.status).toBe(409);
    expect((await f.admin.post(confirm, { url })).status).toBe(200);
    await open.sweep();
    expect(folders("open")).toEqual(["fine"]);
    expect((await f.topicRepo("other")).backup).toMatchObject({ confirmPublic: false });
    expect(await f.audits("skill.repo.public_confirmed")).toEqual([{ repoId: id, url }]);
  });
});
