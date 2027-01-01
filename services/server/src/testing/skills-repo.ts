import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HttpClient } from "isomorphic-git";
import { Envelope } from "@kaiju/db";
import type { SkillRepoList, SkillRepoView } from "@kaiju/protocol";
import { readKaijuPackage, type KaijuPackage } from "../skills/kaiju-packages.js";
import { mirrorHttpClient } from "../skills/mirror/http-client.js";
import { SkillRepoChecker, type RepoRequest } from "../skills/repos/checker.js";
import type { TestBrowser } from "./browser.js";
import { selfSignedCert, startGitServer, type GitServer } from "./git-http-server.js";
import { openHarness, type Harness } from "./harness.js";
import { MemoryObjects } from "./memory-objects.js";

/** A server with a Site admin and a member, and its Skills Repos on a local HTTPS git server. */
export const SKILLS_ORIGIN = "https://git.skills-host.test";
export const SKILLS_TOKEN = "ghp_reader-secret-token-42";
export const SKILLS_CREDS = { username: "x-access-token", token: SKILLS_TOKEN };

export type Files = Record<string, string>;

export const skillFiles = (
  name: string,
  semver: string,
  body = "Use it.",
  manifest = "",
): Files => ({
  "SKILL.md": `---\nname: ${name}\ndescription: Does ${name}.\n---\n# ${name}\n\n${body}\n`,
  "kaiju.skill.yaml": `apiVersion: kobe.dev/skill/v1\nname: ${name}\nversion: ${semver}\nsummary: Does ${name}.\nlicense: Apache-2.0\n${manifest}`,
});

/** The files as they sit in the repository. */
export const under = (name: string, files: Files, folder = "skills/"): Files =>
  Object.fromEntries(Object.entries(files).map(([at, text]) => [`${folder}${name}/${at}`, text]));

export class SkillsRepoFixture {
  readonly objects = new MemoryObjects();
  readonly blobs = { objects: this.objects, prefix: "kaiju/" };
  readonly envelope = new Envelope("e".repeat(48));
  readonly asked: RepoRequest[] = [];
  clock = new Date("2026-12-31T10:00:00.000Z");
  kicks = 0;
  h!: Harness;
  git!: GitServer;
  admin!: TestBrowser;
  member!: TestBrowser;
  checker!: SkillRepoChecker;
  private work = "";
  private ca = "";

  async open(): Promise<void> {
    this.work = mkdtempSync(path.join(tmpdir(), "kaiju-skill-repos-test-"));
    const cert = selfSignedCert("localhost");
    this.ca = cert.cert;
    this.git = await startGitServer({ credentials: SKILLS_CREDS, tls: cert });
    this.h = await openHarness({ blobs: this.blobs, envelope: this.envelope }, () => ({
      skillRepos: { kick: () => void (this.kicks += 1) },
    }));
    await this.h.createUser("admin@repos.test", "admin");
    await this.h.createUser("member@repos.test");
    this.admin = await this.h.signIn("admin@repos.test");
    this.member = await this.h.signIn("member@repos.test");
    this.checker = this.newChecker((request) => {
      this.asked.push(request);
      return this.client(request);
    });
  }

  async close(): Promise<void> {
    await this.h?.close();
    await this.git?.close();
    rmSync(this.work, { recursive: true, force: true });
  }

  newChecker(http: (request: RepoRequest) => HttpClient): SkillRepoChecker {
    return new SkillRepoChecker({
      db: this.h.deps.database.db,
      pool: this.h.deps.database.pool,
      blobs: this.blobs,
      envelope: this.envelope,
      now: () => this.clock,
      jitter: () => 0,
      http,
    });
  }

  /** The client the server would use, with the made-up host answered by the local git server. */
  client(request: RepoRequest): HttpClient {
    const client = mirrorHttpClient({
      remote: this.git.origin,
      credentials: request.credentials,
      deadlineAt: request.deadlineAt,
      proxy: null,
      ca: this.ca,
    });
    return {
      request: (req) =>
        client.request({ ...req, url: req.url.replace(SKILLS_ORIGIN, this.git.origin) }),
    };
  }

  tempDir(prefix: string): string {
    return mkdtempSync(path.join(this.work, prefix));
  }

  /** Pushes a commit after which the repository holds exactly `files`; its id. */
  push(repo: string, files: Files, branch = "main"): string {
    const dir = this.tempDir("clone-");
    const run = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: dir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    const bare = path.join(this.git.root, `${repo}.git`);
    run("init", "-q", "-b", branch);
    run("config", "user.email", "a@b.invalid");
    run("config", "user.name", "A");
    if (run("ls-remote", bare, `refs/heads/${branch}`) !== "") {
      run("fetch", "-q", bare, branch);
      run("reset", "-q", "--soft", "FETCH_HEAD");
    }
    writeTree(dir, files);
    run("add", "-A");
    run("commit", "-q", "-m", "skills");
    run("push", "-q", bare, `HEAD:refs/heads/${branch}`);
    return run("rev-parse", "HEAD").trim();
  }

  /** The skills as packages the server ships. */
  async packages(skills: Readonly<Record<string, Files>>): Promise<KaijuPackage[]> {
    const dir = this.tempDir("shipped-");
    for (const [name, files] of Object.entries(skills)) writeTree(path.join(dir, name), files);
    return Promise.all(Object.keys(skills).map((name) => readKaijuPackage(dir, name)));
  }

  async allow(host: string): Promise<void> {
    await this.h.admin.query(
      `INSERT INTO egress_domains (domain, in_ceiling) VALUES ($1, true)
       ON CONFLICT (domain) DO UPDATE SET in_ceiling = true`,
      [host],
    );
  }

  async site(): Promise<SkillRepoView> {
    const { repos } = (await this.admin.get("/v1/site/skill-repos"))
      .json as unknown as SkillRepoList;
    const repo = repos.find((r) => r.kind === "site");
    if (!repo) throw new Error("no Site Skills Repo");
    return repo;
  }

  async patch(body: Record<string, unknown>) {
    return this.admin.patch(`/v1/site/skill-repos/${(await this.site()).id}`, body);
  }

  /** The Site Skills Repo is now this one of the local server's. */
  async pointAt(repo: string, folder = "skills"): Promise<void> {
    this.git.repo(repo);
    await this.allow(new URL(SKILLS_ORIGIN).hostname);
    const res = await this.patch({
      url: `${SKILLS_ORIGIN}/${repo}.git`,
      folder,
      branch: "main",
      token: SKILLS_TOKEN,
    });
    if (res.status !== 200) throw new Error(`not pointed: ${JSON.stringify(res.json)}`);
  }

  /** Check now, through the API and the job. */
  async checkNow(): Promise<SkillRepoView> {
    const res = await this.admin.post(`/v1/site/skill-repos/${(await this.site()).id}/check`, {});
    if (res.status !== 202) throw new Error(`not checked: ${JSON.stringify(res.json)}`);
    await this.checker.sweep();
    return this.site();
  }

  async topicRepo(tag: string): Promise<SkillRepoView> {
    const { repos } = (await this.admin.get("/v1/site/skill-repos"))
      .json as unknown as SkillRepoList;
    const repo = repos.find((r) => r.tag?.name === tag);
    if (!repo) throw new Error(`no repository on the tag ${tag}`);
    return repo;
  }

  /** A topic tag (made if need be) with this repository of the local server's, read once. */
  async addTopicRepo(
    tag: string,
    repo: string,
    direction: "get" | "back_up" = "get",
  ): Promise<SkillRepoView> {
    this.git.repo(repo);
    await this.allow(new URL(SKILLS_ORIGIN).hostname);
    await this.admin.post("/v1/site/skills/tags", { name: tag });
    const { rows } = await this.h.admin.query<{ id: string }>(
      `SELECT id FROM registry_tags WHERE name = $1`,
      [tag],
    );
    const res = await this.admin.post("/v1/site/skill-repos", {
      tagId: rows[0]?.id,
      direction,
      url: `${SKILLS_ORIGIN}/${repo}.git`,
      token: SKILLS_TOKEN,
    });
    if (res.status !== 201) throw new Error(`not added: ${JSON.stringify(res.json)}`);
    await this.checker.sweep();
    return this.topicRepo(tag);
  }

  /** Confirms what the tag's repository changes, as the console does. */
  async activate(tag: string): Promise<SkillRepoView> {
    const at = `/v1/site/skill-repos/${(await this.topicRepo(tag)).id}`;
    const { commit, lose } = (await this.admin.get(`${at}/tag-changes`)).json as {
      commit: string;
      lose: { id: string }[];
    };
    const res = await this.admin.post(`${at}/activate`, { commit, lose: lose.map((s) => s.id) });
    if (res.status !== 200) throw new Error(`not active: ${JSON.stringify(res.json)}`);
    await this.checker.sweep();
    return this.topicRepo(tag);
  }

  /** Checks the tag's repository again, as its next daily check would. */
  async checkTopic(tag: string): Promise<SkillRepoView> {
    const { id } = await this.topicRepo(tag);
    const res = await this.admin.post(`/v1/site/skill-repos/${id}/check`, {});
    if (res.status !== 202) throw new Error(`not checked: ${JSON.stringify(res.json)}`);
    await this.checker.sweep();
    return this.topicRepo(tag);
  }

  async audits(action: string): Promise<Record<string, unknown>[]> {
    const { rows } = await this.h.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE action = $1 ORDER BY seq`,
      [action],
    );
    return rows.map((r) => r.target);
  }
}

function writeTree(dir: string, files: Files): void {
  for (const [at, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, at)), { recursive: true });
    writeFileSync(path.join(dir, at), text);
  }
}
