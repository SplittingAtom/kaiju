import * as db from "@kaiju/db";
import {
  SITE_SKILLS_REPO_URL,
  SKILL_REPO_ENTRY_STATES,
  SKILL_REPO_ERRORS,
  SKILL_REPO_KINDS,
  SKILL_REPO_PROBLEMS,
  type SkillRepoList,
  type SkillRepoView,
} from "@kaiju/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  SKILLS_CREDS as CREDS,
  SKILLS_ORIGIN as ORIGIN,
  SKILLS_TOKEN as TOKEN,
  SkillsRepoFixture,
  skillFiles as skill,
  under,
} from "../../testing/skills-repo.js";
import { readVerified } from "../blob-read.js";
import { seedKaijuSkills } from "../kaiju-seed.js";
import { repoRetryMs } from "./checker.js";

/** KOBE-1188: Skills Repos against a local HTTPS git server. */
const f = new SkillsRepoFixture();
const states = (r: SkillRepoView) =>
  Object.fromEntries(r.skills.map((s) => [s.name, s.problem?.code ?? s.state]));

beforeAll(() => f.open());
afterAll(() => f.close());

describe("Skills Repos (KOBE-1188)", () => {
  it("keeps the protocol's lists and the database's equal", () => {
    expect(db.SKILL_REPO_KINDS).toEqual(SKILL_REPO_KINDS);
    expect(db.SKILL_REPO_ENTRY_STATES).toEqual(SKILL_REPO_ENTRY_STATES);
    expect(db.SKILL_REPO_PROBLEMS).toEqual(SKILL_REPO_PROBLEMS);
    expect(db.SKILL_REPO_ERRORS).toEqual(SKILL_REPO_ERRORS);
  });

  it("has the Site Skills Repo built in, for Site admins only", async () => {
    const repos = ((await f.admin.get("/v1/site/skill-repos")).json as unknown as SkillRepoList)
      .repos;
    expect(repos).toHaveLength(1);
    expect(repos[0]).toMatchObject({
      kind: "site",
      url: SITE_SKILLS_REPO_URL,
      branch: "main",
      folder: "skills",
      enabled: true,
      token: null,
      host: { name: "github.com", inCeiling: false },
      skills: [],
    });
    const id = repos[0]?.id;
    expect((await f.member.get("/v1/site/skill-repos")).status).toBe(403);
    expect((await f.member.patch(`/v1/site/skill-repos/${id}`, { enabled: false })).status).toBe(
      403,
    );
    expect((await f.member.post(`/v1/site/skill-repos/${id}/check`, {})).status).toBe(403);
  });

  it("asks nothing of a host outside the egress ceiling and names it (ac-1)", async () => {
    expect(await f.checker.sweep()).toEqual({ checked: 1, failed: 1 });
    expect(f.asked).toEqual([]);
    const repo = await f.site();
    expect(repo.error).toEqual({
      code: "host_not_allowed",
      message: "github.com is not in the egress ceiling. Add github.com to it, then check again.",
    });
    expect(await f.audits("skill.repo.check_failed")).toEqual([
      { repoId: repo.id, host: "github.com", error: "host_not_allowed" },
    ]);
    // Backing off: not due again, and the same refusal is audited once.
    expect(await f.checker.sweep()).toEqual({ checked: 0, failed: 0 });
    await f.checkNow();
    expect(await f.audits("skill.repo.check_failed")).toHaveLength(1);
    // A fresh install the check already ran on is still one a backup can be restored into.
    const { rows } = await f.h.admin.query(
      `SELECT action FROM audit_log
        WHERE action LIKE 'skill.repo.%' AND NOT (${db.startupSeed("audit_log")?.rows})`,
    );
    expect(rows).toEqual([]);
    expect([1, 2, 3, 20].map((n) => repoRetryMs(n) / 3_600_000)).toEqual([1, 2, 4, 24]);
  });

  it("takes https addresses without credentials only (ac-1)", async () => {
    for (const url of [
      "http://localhost/skills.git",
      "https://user:secret@localhost/skills.git",
      "https://localhost/skills.git?token=x",
      "ssh://git@localhost/skills.git",
    ])
      expect((await f.patch({ url })).status, url).toBe(400);
    for (const branch of ["-x", "a..b", "a/", "refs/heads/x.lock", "a b"])
      expect((await f.patch({ branch })).status, branch).toBe(400);
    expect((await f.patch({})).status).toBe(400);
  });

  it("seals the token, never returns it and drops it with its address (ac-2)", async () => {
    const res = await f.patch({ token: TOKEN });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.json)).not.toContain(TOKEN);
    expect((await f.site()).token).toEqual({ username: "x-access-token", hint: "••••n-42" });
    const stored = (await f.h.admin.query(`SELECT * FROM skill_repos`)).rows;
    expect(JSON.stringify(stored)).not.toContain(TOKEN);
    await f.patch({ url: "https://elsewhere.test/other.git" });
    expect((await f.site()).token).toBeNull();
    const log = await f.h.admin.query(
      `SELECT target FROM audit_log WHERE action LIKE 'skill.repo.%'`,
    );
    expect(JSON.stringify(log.rows)).not.toContain(TOKEN);
    expect((await f.audits("skill.repo.updated")).map((t) => t.signIn)).toEqual(["set", "dropped"]);
  });

  /** Points the Site Skills Repo at a repository of the local server, with its token. */
  it("records each skill as new, newer, unchanged, conflicting, invalid, held back or gone", async () => {
    // The Site holds two of Kaiju's skills, at 1.0.0.
    const names = ["notes", "plans", "reused", "older", "left"];
    const packages = await f.packages(
      Object.fromEntries(names.map((n) => [n, skill(n, n === "older" ? "2.0.0" : "1.0.0")])),
    );
    const log = { info() {}, warn() {}, error() {} };
    await seedKaijuSkills({ db: f.h.deps.database.db, blobs: f.blobs, log, packages });
    await f.h.admin.query(`INSERT INTO registry_skills (name, summary) VALUES ('taken', 'Ours.')`);

    await f.pointAt("site");
    const commit = f.push("site", {
      "README.md": "Skills.",
      "catalog.json": "{}",
      "skills/README.md": "Not a skill.",
      ...under("notes", skill("notes", "1.0.0")),
      // The Catalog mirror's provenance.json is not part of the package (ac-4).
      "skills/notes/provenance.json": `{"from":"another install"}`,
      ...under("plans", skill("plans", "1.1.0", "Better.", "changelog: Better plans.\n")),
      ...under("reused", skill("reused", "1.0.0", "Changed.")),
      ...under("older", skill("older", "1.5.0")),
      ...under("fresh", skill("fresh", "0.1.0")),
      ...under("taken", skill("taken", "1.0.0")),
      ...under("broken", { "SKILL.md": "no frontmatter" }),
      ...under("nameless", { "SKILL.md": skill("nameless", "1.0.0")["SKILL.md"] as string }),
      ...under("other", skill("misnamed", "1.0.0")),
      ...under("Bad Name", skill("bad", "1.0.0")),
      // Made for a later Kaiju: a key this one does not know is no reason to call it broken (ac-5).
      ...under("future", skill("future", "3.0.0", "Use it.", "skillLevel: 99\nnewAbility: yes\n")),
    });
    const before = f.kicks;
    const repo = await f.checkNow();
    expect(f.kicks).toBe(before + 1);
    expect(repo).toMatchObject({ error: null, commit, checking: false });
    expect(states(repo)).toEqual({
      notes: "unchanged",
      plans: "newer",
      reused: "version_reused",
      older: "version_not_newer",
      fresh: "new",
      taken: "name_taken",
      broken: "package_rules",
      nameless: "package_rules",
      other: "package_rules",
      "Bad Name": "package_rules",
      future: "needs_skill_level",
      left: "gone",
    });
    const by = new Map(repo.skills.map((s) => [s.name, s]));
    expect(by.get("plans")).toMatchObject({
      semver: "1.1.0",
      installedSemver: "1.0.0",
      changelog: "Better plans.",
      verdict: "pass",
      editedHere: false,
    });
    expect(by.get("reused")?.problem?.message).toContain("must raise the version");
    expect(by.get("future")).toMatchObject({
      semver: "3.0.0",
      state: "held_back",
      problem: { message: expect.stringContaining("needs skill level 99") as string },
    });
  });

  it("keeps what an admin would bring in, byte for byte, and changes nothing else", async () => {
    const { rows } = await f.h.admin.query<{ k: string; h: string; n: number }>(
      `SELECT package_storage_key AS k, package_hash AS h, package_size_bytes AS n
         FROM skill_repo_entries WHERE state IN ('new', 'newer')`,
    );
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(await readVerified(f.blobs, r.k, r.h, r.n)).not.toBeNull();
    const plans = await f.h.admin.query(
      `SELECT v.semver FROM registry_versions v JOIN registry_skills s ON s.id = v.skill_id
        WHERE s.name IN ('plans', 'fresh')`,
    );
    expect(plans.rows).toEqual([{ semver: "1.0.0" }]);
  });

  it("audits findings and refusals once, by name and reason (ac-7)", async () => {
    const repo = await f.site();
    expect(await f.audits("skill.repo.checked")).toEqual([
      {
        repoId: repo.id,
        commit: repo.commit,
        new: 1,
        newer: 1,
        unchanged: 1,
        rejected: 0,
        conflicting: 1,
        invalid: 6,
        heldBack: 1,
        gone: 1,
      },
    ]);
    const refused = await f.audits("skill.repo.skill_refused");
    expect(refused).toHaveLength(8);
    expect(refused).toContainEqual({
      repoId: repo.id,
      name: "reused",
      semver: "1.0.0",
      commit: repo.commit,
      problem: "version_reused",
    });
    const real = await f.h.admin.query(
      `SELECT name FROM skill_repo_entries
        WHERE NOT (${db.startupSeed("skill_repo_entries")?.rows})`,
    );
    expect(real.rows).toEqual([]);
    await f.checkNow();
    expect(await f.audits("skill.repo.checked")).toHaveLength(1);
    expect(await f.audits("skill.repo.skill_refused")).toHaveLength(8);
  });

  it("sends git's own request and the token to that host, nothing about the Site (ac-2, ac-6)", async () => {
    const sent = f.git.requests.slice();
    expect(sent.length).toBeGreaterThan(0);
    for (const r of sent) {
      expect(new URL(r.url, f.git.origin).pathname).toMatch(
        /^\/site\.git\/(info\/refs|git-upload-pack)$/,
      );
      expect(r.authorization).toBe(
        `Basic ${Buffer.from(`${CREDS.username}:${TOKEN}`).toString("base64")}`,
      );
    }
    expect(new Set(f.asked.map((a) => a.url))).toEqual(new Set([`${ORIGIN}/site.git`]));
  });

  it("is due again a day later, and not before", async () => {
    expect(await f.checker.sweep()).toEqual({ checked: 0, failed: 0 });
    f.clock = new Date(f.clock.getTime() + 24 * 60 * 60_000 + 1);
    expect(await f.checker.sweep()).toEqual({ checked: 1, failed: 0 });
  });

  it("keeps what it knew when the repository can't be read, and says why", async () => {
    const known = (await f.site()).skills.length;
    await f.h.admin.query(`UPDATE skill_repos SET branch = 'nope'`);
    let repo = await f.checkNow();
    expect(repo.error?.code).toBe("branch_not_found");
    expect(repo.skills).toHaveLength(known);
    await f.h.admin.query(`UPDATE skill_repos SET branch = 'main', folder = 'elsewhere'`);
    expect((await f.checkNow()).error?.code).toBe("folder_not_found");
    await f.h.admin.query(`UPDATE skill_repos SET folder = 'skills'`);
    await f.patch({ token: "wrong-token-12345" });
    repo = await f.checkNow();
    expect(repo.error?.code).toBe("sign_in_refused");
    expect(JSON.stringify(repo)).not.toContain("wrong-token-12345");
    // Sealed for another address: it does not open, and nothing is f.asked.
    await f.h.admin.query(`UPDATE skill_repos SET url = url || '/'`);
    const before = f.asked.length;
    expect((await f.checkNow()).error?.code).toBe("token_unreadable");
    expect(f.asked).toHaveLength(before);
  });

  it("writes nothing when the address changed while it was being read", async () => {
    await f.pointAt("moved");
    f.push("moved", under("fresh", skill("fresh", "0.1.0")));
    const racing = f.newChecker((r) => {
      const client = f.client(r);
      return {
        async request(req) {
          await f.h.admin.query(`UPDATE skill_repos SET revision = revision + 1`);
          return client.request(req);
        },
      };
    });
    await racing.sweep();
    const repo = await f.site();
    expect(repo).toMatchObject({ commit: null, lastCheckedAt: null, error: null });
  });

  it("reads another folder, the root included, and refuses an empty one", async () => {
    await f.pointAt("root", "");
    f.push("root", under("fresh", skill("fresh", "0.1.0"), ""));
    expect(states(await f.checkNow())).toMatchObject({ fresh: "new" });
    await f.pointAt("empty", "");
    f.push("empty", { "README.md": "Nothing." });
    expect((await f.checkNow()).error?.code).toBe("no_skills");
  });

  it("never offers what the scanner blocks", async () => {
    await f.pointAt("blocked");
    f.push("blocked", {
      ...under("bad", skill("bad", "1.0.0")),
      "skills/bad/lib/mod.pyc": "\u0000compiled",
    });
    const repo = await f.checkNow();
    expect(states(repo)).toMatchObject({ bad: "scan_block" });
    expect(repo.skills.find((s) => s.name === "bad")?.verdict).toBe("block");
  });

  it("does not check a repository that is off", async () => {
    await f.patch({ enabled: false });
    const id = (await f.site()).id;
    expect((await f.admin.post(`/v1/site/skill-repos/${id}/check`, {})).status).toBe(409);
    expect(await f.checker.sweep()).toEqual({ checked: 0, failed: 0 });
  });
});
