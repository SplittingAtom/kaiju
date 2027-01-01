import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Envelope } from "@kaiju/db";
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
import type { HttpClient } from "isomorphic-git";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestBrowser } from "../../testing/browser.js";
import { selfSignedCert, startGitServer, type GitServer } from "../../testing/git-http-server.js";
import { openHarness, type Harness } from "../../testing/harness.js";
import { MemoryObjects } from "../../testing/memory-objects.js";
import { readVerified } from "../blob-read.js";
import { seedKaijuSkills } from "../kaiju-seed.js";
import { readKaijuPackage } from "../kaiju-packages.js";
import { mirrorHttpClient } from "../mirror/http-client.js";
import { SkillRepoChecker, repoRetryMs, type RepoRequest } from "./checker.js";

/** KOBE-1188: Skills Repos against a local HTTPS git server. */
const ORIGIN = "https://git.skills-host.test";
const TOKEN = "ghp_reader-secret-token-42";
const CREDS = { username: "x-access-token", token: TOKEN };
const objects = new MemoryObjects();
const blobs = { objects, prefix: "kaiju/" };
const envelope = new Envelope("e".repeat(48));
let h: Harness;
let git: GitServer;
let cert: { key: string; cert: string };
let admin: TestBrowser;
let member: TestBrowser;
let work: string;
let checker: SkillRepoChecker;
let clock = new Date("2026-12-31T10:00:00.000Z");
const asked: RepoRequest[] = [];
let kicks = 0;

type Files = Record<string, string>;

const skill = (name: string, semver: string, body = "Use it.", manifest = ""): Files => ({
  "SKILL.md": `---\nname: ${name}\ndescription: Does ${name}.\n---\n# ${name}\n\n${body}\n`,
  "kaiju.skill.yaml": `apiVersion: kobe.dev/skill/v1\nname: ${name}\nversion: ${semver}\nsummary: Does ${name}.\nlicense: Apache-2.0\n${manifest}`,
});

/** Replaces what the repository holds and pushes it; the new commit. */
function push(repo: string, files: Files, branch = "main"): string {
  const dir = mkdtempSync(path.join(work, "clone-"));
  const run = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const bare = path.join(git.root, `${repo}.git`);
  run("init", "-q", "-b", branch);
  run("config", "user.email", "a@b.invalid");
  run("config", "user.name", "A");
  for (const [at, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, at)), { recursive: true });
    writeFileSync(path.join(dir, at), text);
  }
  run("add", "-A");
  run("commit", "-q", "-m", "skills");
  run("push", "-q", "--force", bare, `HEAD:refs/heads/${branch}`);
  return run("rev-parse", "HEAD").trim();
}

/** The client the server would use, with the made-up host answered by the local git server. */
function toGitServer(request: RepoRequest): HttpClient {
  const client = mirrorHttpClient({
    remote: git.origin,
    credentials: request.credentials,
    deadlineAt: request.deadlineAt,
    proxy: null,
    ca: cert.cert,
  });
  return {
    request: (req) => client.request({ ...req, url: req.url.replace(ORIGIN, git.origin) }),
  };
}

const under = (name: string, files: Files, folder = "skills/"): Files =>
  Object.fromEntries(Object.entries(files).map(([at, text]) => [`${folder}${name}/${at}`, text]));

const list = async () => (await admin.get("/v1/site/skill-repos")).json as unknown as SkillRepoList;
const site = async (): Promise<SkillRepoView> => {
  const repo = (await list()).repos.find((r) => r.kind === "site");
  if (!repo) throw new Error("no Site Skills Repo");
  return repo;
};
const patch = async (body: Record<string, unknown>, id?: string) =>
  admin.patch(`/v1/site/skill-repos/${id ?? (await site()).id}`, body);

/** Check now, through the API and the job. */
async function checkNow(): Promise<SkillRepoView> {
  const res = await admin.post(`/v1/site/skill-repos/${(await site()).id}/check`, {});
  expect(res.status, JSON.stringify(res.json)).toBe(202);
  await checker.sweep();
  return site();
}
const states = (r: SkillRepoView) =>
  Object.fromEntries(r.skills.map((s) => [s.name, s.problem?.code ?? s.state]));

const audits = async (action: string) =>
  (
    await h.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE action = $1 ORDER BY seq`,
      [action],
    )
  ).rows.map((r) => r.target);

async function allow(host: string) {
  await h.admin.query(
    `INSERT INTO egress_domains (domain, in_ceiling) VALUES ($1, true)
     ON CONFLICT (domain) DO UPDATE SET in_ceiling = true`,
    [host],
  );
}

beforeAll(async () => {
  work = mkdtempSync(path.join(tmpdir(), "kaiju-skill-repos-test-"));
  cert = selfSignedCert("localhost");
  git = await startGitServer({ credentials: CREDS, tls: cert });
  h = await openHarness({ blobs, envelope }, () => ({
    skillRepos: { kick: () => void (kicks += 1) },
  }));
  await h.createUser("admin@repos.test", "admin");
  await h.createUser("member@repos.test");
  admin = await h.signIn("admin@repos.test");
  member = await h.signIn("member@repos.test");
  checker = new SkillRepoChecker({
    db: h.deps.database.db,
    pool: h.deps.database.pool,
    blobs,
    envelope,
    now: () => clock,
    jitter: () => 0,
    http: (request) => {
      asked.push(request);
      return toGitServer(request);
    },
  });
});
afterAll(async () => {
  await h?.close();
  await git?.close();
  rmSync(work, { recursive: true, force: true });
});

describe("Skills Repos (KOBE-1188)", () => {
  it("keeps the protocol's lists and the database's equal", () => {
    expect(db.SKILL_REPO_KINDS).toEqual(SKILL_REPO_KINDS);
    expect(db.SKILL_REPO_ENTRY_STATES).toEqual(SKILL_REPO_ENTRY_STATES);
    expect(db.SKILL_REPO_PROBLEMS).toEqual(SKILL_REPO_PROBLEMS);
    expect(db.SKILL_REPO_ERRORS).toEqual(SKILL_REPO_ERRORS);
  });

  it("has the Site Skills Repo built in, for Site admins only", async () => {
    const repos = (await list()).repos;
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
    expect((await member.get("/v1/site/skill-repos")).status).toBe(403);
    expect((await member.patch(`/v1/site/skill-repos/${id}`, { enabled: false })).status).toBe(403);
    expect((await member.post(`/v1/site/skill-repos/${id}/check`, {})).status).toBe(403);
  });

  it("asks nothing of a host outside the egress ceiling and names it (ac-1)", async () => {
    expect(await checker.sweep()).toEqual({ checked: 1, failed: 1 });
    expect(asked).toEqual([]);
    const repo = await site();
    expect(repo.error).toEqual({
      code: "host_not_allowed",
      message: "github.com is not in the egress ceiling. Add github.com to it, then check again.",
    });
    expect(await audits("skill.repo.check_failed")).toEqual([
      { repoId: repo.id, host: "github.com", error: "host_not_allowed" },
    ]);
    // Backing off: not due again, and the same refusal is audited once.
    expect(await checker.sweep()).toEqual({ checked: 0, failed: 0 });
    await checkNow();
    expect(await audits("skill.repo.check_failed")).toHaveLength(1);
    // A fresh install the check already ran on is still one a backup can be restored into.
    const { rows } = await h.admin.query(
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
      expect((await patch({ url })).status, url).toBe(400);
    for (const branch of ["-x", "a..b", "a/", "refs/heads/x.lock", "a b"])
      expect((await patch({ branch })).status, branch).toBe(400);
    expect((await patch({})).status).toBe(400);
  });

  it("seals the token, never returns it and drops it with its address (ac-2)", async () => {
    const res = await patch({ token: TOKEN });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.json)).not.toContain(TOKEN);
    expect((await site()).token).toEqual({ username: "x-access-token", hint: "••••n-42" });
    const stored = (await h.admin.query(`SELECT * FROM skill_repos`)).rows;
    expect(JSON.stringify(stored)).not.toContain(TOKEN);
    await patch({ url: "https://elsewhere.test/other.git" });
    expect((await site()).token).toBeNull();
    const log = await h.admin.query(
      `SELECT target FROM audit_log WHERE action LIKE 'skill.repo.%'`,
    );
    expect(JSON.stringify(log.rows)).not.toContain(TOKEN);
    expect((await audits("skill.repo.updated")).map((t) => t.signIn)).toEqual(["set", "dropped"]);
  });

  /** Points the Site Skills Repo at a repository of the local server, with its token. */
  async function pointAt(repo: string, folder = "skills") {
    git.repo(repo);
    await allow("git.skills-host.test");
    const res = await patch({ url: `${ORIGIN}/${repo}.git`, folder, branch: "main", token: TOKEN });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
  }

  it("records each skill as new, newer, unchanged, conflicting, invalid, held back or gone", async () => {
    // The Site holds two of Kaiju's skills, at 1.0.0.
    const dir = mkdtempSync(path.join(work, "shipped-"));
    for (const name of ["notes", "plans", "reused", "older", "left"]) {
      mkdirSync(path.join(dir, name));
      for (const [at, text] of Object.entries(skill(name, name === "older" ? "2.0.0" : "1.0.0")))
        writeFileSync(path.join(dir, name, at), text);
    }
    const packages = await Promise.all(
      ["notes", "plans", "reused", "older", "left"].map((n) => readKaijuPackage(dir, n)),
    );
    const log = { info() {}, warn() {}, error() {} };
    await seedKaijuSkills({ db: h.deps.database.db, blobs, log, packages });
    await h.admin.query(`INSERT INTO registry_skills (name, summary) VALUES ('taken', 'Ours.')`);

    await pointAt("site");
    const commit = push("site", {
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
    const before = kicks;
    const repo = await checkNow();
    expect(kicks).toBe(before + 1);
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
    const { rows } = await h.admin.query<{ k: string; h: string; n: number }>(
      `SELECT package_storage_key AS k, package_hash AS h, package_size_bytes AS n
         FROM skill_repo_entries WHERE state IN ('new', 'newer')`,
    );
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(await readVerified(blobs, r.k, r.h, r.n)).not.toBeNull();
    const plans = await h.admin.query(
      `SELECT v.semver FROM registry_versions v JOIN registry_skills s ON s.id = v.skill_id
        WHERE s.name IN ('plans', 'fresh')`,
    );
    expect(plans.rows).toEqual([{ semver: "1.0.0" }]);
  });

  it("audits findings and refusals once, by name and reason (ac-7)", async () => {
    const repo = await site();
    expect(await audits("skill.repo.checked")).toEqual([
      {
        repoId: repo.id,
        commit: repo.commit,
        new: 1,
        newer: 1,
        unchanged: 1,
        conflicting: 1,
        invalid: 6,
        heldBack: 1,
        gone: 1,
      },
    ]);
    const refused = await audits("skill.repo.skill_refused");
    expect(refused).toHaveLength(8);
    expect(refused).toContainEqual({
      repoId: repo.id,
      name: "reused",
      semver: "1.0.0",
      commit: repo.commit,
      problem: "version_reused",
    });
    const real = await h.admin.query(
      `SELECT name FROM skill_repo_entries
        WHERE NOT (${db.startupSeed("skill_repo_entries")?.rows})`,
    );
    expect(real.rows).toEqual([]);
    await checkNow();
    expect(await audits("skill.repo.checked")).toHaveLength(1);
    expect(await audits("skill.repo.skill_refused")).toHaveLength(8);
  });

  it("sends git's own request and the token to that host, nothing about the Site (ac-2, ac-6)", async () => {
    const sent = git.requests.slice();
    expect(sent.length).toBeGreaterThan(0);
    for (const r of sent) {
      expect(new URL(r.url, git.origin).pathname).toMatch(
        /^\/site\.git\/(info\/refs|git-upload-pack)$/,
      );
      expect(r.authorization).toBe(
        `Basic ${Buffer.from(`${CREDS.username}:${TOKEN}`).toString("base64")}`,
      );
    }
    expect(new Set(asked.map((a) => a.url))).toEqual(new Set([`${ORIGIN}/site.git`]));
  });

  it("is due again a day later, and not before", async () => {
    expect(await checker.sweep()).toEqual({ checked: 0, failed: 0 });
    clock = new Date(clock.getTime() + 24 * 60 * 60_000 + 1);
    expect(await checker.sweep()).toEqual({ checked: 1, failed: 0 });
  });

  it("keeps what it knew when the repository can't be read, and says why", async () => {
    const known = (await site()).skills.length;
    await h.admin.query(`UPDATE skill_repos SET branch = 'nope'`);
    let repo = await checkNow();
    expect(repo.error?.code).toBe("branch_not_found");
    expect(repo.skills).toHaveLength(known);
    await h.admin.query(`UPDATE skill_repos SET branch = 'main', folder = 'elsewhere'`);
    expect((await checkNow()).error?.code).toBe("folder_not_found");
    await h.admin.query(`UPDATE skill_repos SET folder = 'skills'`);
    await patch({ token: "wrong-token-12345" });
    repo = await checkNow();
    expect(repo.error?.code).toBe("sign_in_refused");
    expect(JSON.stringify(repo)).not.toContain("wrong-token-12345");
    // Sealed for another address: it does not open, and nothing is asked.
    await h.admin.query(`UPDATE skill_repos SET url = url || '/'`);
    const before = asked.length;
    expect((await checkNow()).error?.code).toBe("token_unreadable");
    expect(asked).toHaveLength(before);
  });

  it("writes nothing when the address changed while it was being read", async () => {
    await pointAt("moved");
    push("moved", under("fresh", skill("fresh", "0.1.0")));
    const racing = new SkillRepoChecker({
      db: h.deps.database.db,
      pool: h.deps.database.pool,
      blobs,
      envelope,
      http: (r) => {
        const client = toGitServer(r);
        return {
          async request(req) {
            await h.admin.query(`UPDATE skill_repos SET revision = revision + 1`);
            return client.request(req);
          },
        };
      },
    });
    await racing.sweep();
    const repo = await site();
    expect(repo).toMatchObject({ commit: null, lastCheckedAt: null, error: null });
  });

  it("reads another folder, the root included, and refuses an empty one", async () => {
    await pointAt("root", "");
    push("root", under("fresh", skill("fresh", "0.1.0"), ""));
    expect(states(await checkNow())).toMatchObject({ fresh: "new" });
    await pointAt("empty", "");
    push("empty", { "README.md": "Nothing." });
    expect((await checkNow()).error?.code).toBe("no_skills");
  });

  it("never offers what the scanner blocks", async () => {
    await pointAt("blocked");
    push("blocked", {
      ...under("bad", skill("bad", "1.0.0")),
      "skills/bad/lib/mod.pyc": "\u0000compiled",
    });
    const repo = await checkNow();
    expect(states(repo)).toMatchObject({ bad: "scan_block" });
    expect(repo.skills.find((s) => s.name === "bad")?.verdict).toBe("block");
  });

  it("does not check a repository that is off", async () => {
    await patch({ enabled: false });
    const id = (await site()).id;
    expect((await admin.post(`/v1/site/skill-repos/${id}/check`, {})).status).toBe(409);
    expect(await checker.sweep()).toEqual({ checked: 0, failed: 0 });
  });
});
