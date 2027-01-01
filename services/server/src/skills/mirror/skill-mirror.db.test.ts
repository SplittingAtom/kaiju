import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { skillPackageHashes } from "@kaiju/protocol/node";
import { Envelope } from "@kaiju/db";
import { validateZipBundle } from "../bundle.js";
import { ensureObject } from "../kaiju-seed.js";
import { mirrorHttpClient } from "./http-client.js";
import { SkillMirror } from "./runner.js";
import { sha256Hex } from "../storage.js";
import type { TestBrowser } from "../../testing/browser.js";
import { selfSignedCert, startGitServer, type GitServer } from "../../testing/git-http-server.js";
import { openHarness, type Harness } from "../../testing/harness.js";
import { MemoryObjects } from "../../testing/memory-objects.js";

/**
 * KOBE-343 (SK29, U36): the catalog's optional one-way git mirror against a local HTTPS git
 * server. Off, nothing changes (ac-3); on, each published version becomes a commit and an
 * annotated tag whose tree hashes back to the version's runtime and package hashes (ac-1); pushes
 * are never forced, failures back off per version, show in the Site console and are audited once
 * per streak (ac-2); the token never reaches a stored error. The egress proxy path is covered by
 * http-client.test.ts and the egress proxy's own tests (ac-4).
 */
const CREDS = { username: "x-access-token", token: "mirror-secret-token-42" };
const objects = new MemoryObjects();
const blobs = { objects, prefix: "kaiju/" };
let h: Harness;
let git: GitServer;
let cert: { key: string; cert: string };
let admin: TestBrowser;
let member: TestBrowser;
let adminId = "";
let clock = new Date("2026-10-22T10:00:00.000Z");
let mirror: SkillMirror;
let kicks = 0;
const envelope = new Envelope("e".repeat(48));
/** The token of the chart's Secret. */
let helm: typeof CREDS | null = CREDS;

const MIRROR = "/v1/site/skills/registry/mirror";
const versionIds: Record<string, string> = {};

async function publish(name: string, semver: string, state = "approved"): Promise<string> {
  const skill = await h.admin.query<{ id: string }>(
    `INSERT INTO registry_skills (name, summary) VALUES ($1, 'S.')
     ON CONFLICT (name) DO UPDATE SET name = excluded.name RETURNING id`,
    [name],
  );
  const skillId = skill.rows[0]?.id as string;
  const valid = validateZipBundle(
    zipSync({
      "SKILL.md": strToU8(`---\nname: ${name}\ndescription: Does ${name}.\n---\n# ${semver}\n`),
      "kaiju.skill.yaml": strToU8(
        `apiVersion: kobe.dev/skill/v1\nname: ${name}\nversion: ${semver}\nsummary: S.\nlicense: Apache-2.0\n`,
      ),
      "evals/cases.yaml": strToU8("cases: []\n"),
      "scripts/run.py": strToU8("print('hi')\n"),
    }),
  );
  if (!valid.ok) throw new Error(valid.error.message);
  const b = valid.value;
  const runtimeHash = sha256Hex(b.zip);
  const runtimeKey = await ensureObject(blobs, b.zip, runtimeHash);
  const packageKey = b.packageZip ? await ensureObject(blobs, b.packageZip, b.packageHash) : null;
  const seq = Number(
    (
      await h.admin.query<{ n: number }>(
        `SELECT count(*)::int + 1 AS n FROM registry_versions WHERE skill_id = $1`,
        [skillId],
      )
    ).rows[0]?.n,
  );
  const r = await h.admin.query<{ id: string }>(
    `INSERT INTO registry_versions (skill_id, semver, seq, runtime_hash, package_hash,
       runtime_storage_key, runtime_size_bytes, package_storage_key, manifest, provenance, source,
       scan, verdict, submitted_by, state, reviewed_by, approved_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '{}', '{}', '{}', '{"findings": []}', 'pass', $9,
       $10::registry_version_state, $9, now() + make_interval(secs => $3::int))
     RETURNING id`,
    [
      skillId,
      semver,
      seq,
      runtimeHash,
      b.packageHash,
      runtimeKey,
      b.zip.length,
      packageKey,
      adminId,
      state,
    ],
  );
  const id = r.rows[0]?.id as string;
  versionIds[`${name}@${semver}`] = id;
  return id;
}

const mirrorDoc = async (id: string) =>
  (
    await h.admin.query<{ mirror: Record<string, unknown> | null }>(
      `SELECT mirror FROM registry_versions WHERE id = $1`,
      [id],
    )
  ).rows[0]?.mirror ?? null;

const audits = async (action: string) =>
  (
    await h.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE action = $1 ORDER BY seq`,
      [action],
    )
  ).rows.map((r) => r.target);

async function setMirror(url: string | null, enabled = true) {
  const res = await admin.put("/v1/site/skills/registry/settings", {
    mirror: url ? { enabled, url } : { enabled: false },
  });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
}

/** The files under `skills/<name>/` at a tag, read back with the git CLI. */
function filesAtTag(repo: string, tag: string, name: string): Map<string, Uint8Array> {
  const bare = path.join(git.root, `${repo}.git`);
  const list = execFileSync(
    "git",
    ["ls-tree", "-r", "--name-only", `${tag}^{commit}`, `skills/${name}/`],
    {
      cwd: bare,
      encoding: "utf8",
    },
  )
    .split("\n")
    .filter(Boolean);
  return new Map(
    list.map((p) => [
      p.slice(`skills/${name}/`.length),
      new Uint8Array(execFileSync("git", ["show", `${tag}^{commit}:${p}`], { cwd: bare })),
    ]),
  );
}

beforeAll(async () => {
  cert = selfSignedCert("localhost");
  git = await startGitServer({ credentials: CREDS, tls: cert, publicRepos: new Set(["open"]) });
  // The app gets a handle that counts kicks (sweeps run explicitly here, for determinism).
  h = await openHarness({ blobs, envelope }, () => ({
    skillMirror: {
      kick: () => void (kicks += 1),
      access: (url) => mirror.access(url),
      reader: (url, at) => mirror.reader(url, at),
    },
  }));
  adminId = await h.createUser("admin@mirror.test", "admin");
  await h.createUser("member@mirror.test");
  admin = await h.signIn("admin@mirror.test");
  member = await h.signIn("member@mirror.test");
  // Only this test's versions are in the catalog.
  await h.admin.query(`UPDATE registry_versions SET suspended_at = now()`);
  mirror = new SkillMirror({
    db: h.deps.database.db,
    pool: h.deps.database.pool,
    blobs,
    get credentials() {
      return helm;
    },
    envelope,
    egress: null,
    author: { name: "Kaiju Registry", email: "registry@kaiju.invalid" },
    now: () => clock,
    transport: (remote, credentials) =>
      mirrorHttpClient({ remote, credentials, proxy: null, ca: cert.cert }),
  });
});
afterAll(async () => {
  await h?.close();
  await git?.close();
});

describe("the catalog's git mirror (KOBE-343)", () => {
  it("does nothing while off (ac-3)", async () => {
    await publish("quarterly-report", "1.0.0");
    expect(await mirror.sweep()).toEqual({ ran: false, reason: "off" });
    expect(await mirrorDoc(versionIds["quarterly-report@1.0.0"] as string)).toBeNull();
    expect(git.requests).toEqual([]);
    const status = await admin.get("/v1/site/skills/registry/mirror");
    expect(status.status).toBe(200);
    expect(status.json).toMatchObject({ enabled: false, url: null, pushed: 0, failed: 0 });
  });

  it("pushes each published version as a commit and annotated tag matching its hashes (ac-1)", async () => {
    await publish("quarterly-report", "1.1.0");
    await publish("weekly-digest", "0.1.0");
    await publish("withdrawn-one", "1.0.0", "withdrawn");
    const url = git.repo("catalog");
    const before = kicks;
    await setMirror(url);
    // Turning the mirror on kicks it.
    expect(kicks).toBe(before + 1);
    expect(await mirror.sweep()).toEqual({ ran: true, pushed: 3, failed: 0 });
    for (const key of ["quarterly-report@1.0.0", "quarterly-report@1.1.0", "weekly-digest@0.1.0"]) {
      const [name, semver] = key.split("@") as [string, string];
      const id = versionIds[key] as string;
      const doc = await mirrorDoc(id);
      expect(doc).toMatchObject({ url, status: "pushed", tag: `${name}/v${semver}`, attempts: 0 });
      const row = (
        await h.admin.query<{ runtime_hash: string; package_hash: string }>(
          `SELECT runtime_hash, package_hash FROM registry_versions WHERE id = $1`,
          [id],
        )
      ).rows[0];
      const files = filesAtTag("catalog", `${name}/v${semver}`, name);
      expect(files.has("evals/cases.yaml")).toBe(true);
      expect(skillPackageHashes(files, { kaijuProvenance: true })).toEqual({
        runtimeHash: row?.runtime_hash,
        packageHash: row?.package_hash,
      });
      expect(
        git.git("catalog", ["cat-file", "-t", `${name}/v${semver}`], { bare: true }).trim(),
      ).toBe("tag");
    }
    // Withdrawn versions are never pushed.
    expect(await mirrorDoc(versionIds["withdrawn-one@1.0.0"] as string)).toBeNull();
    expect(git.git("catalog", ["tag", "-l"], { bare: true })).not.toContain("withdrawn-one");
    expect((await audits("registry.mirror.pushed")).map((t) => t.tag).sort()).toEqual([
      "quarterly-report/v1.0.0",
      "quarterly-report/v1.1.0",
      "weekly-digest/v0.1.0",
    ]);
    // A second sweep has nothing to do and pushes nothing.
    const head = git.git("catalog", ["rev-parse", "main"], { bare: true });
    expect(await mirror.sweep()).toEqual({ ran: true, pushed: 0, failed: 0 });
    expect(git.git("catalog", ["rev-parse", "main"], { bare: true })).toBe(head);
    const status = await admin.get("/v1/site/skills/registry/mirror");
    expect(status.json).toMatchObject({
      enabled: true,
      url,
      branch: "main",
      ready: true,
      pushed: 3,
      pending: 0,
      failed: 0,
      hostInCeiling: false,
    });
  });

  it("backs off a failing version, shows it, audits the streak once, and never leaks the token (ac-2)", async () => {
    const broken = await publish("broken-bytes", "1.0.0");
    const keys = (
      await h.admin.query<{ r: string; p: string | null }>(
        `SELECT runtime_storage_key AS r, package_storage_key AS p FROM registry_versions
          WHERE id = $1`,
        [broken],
      )
    ).rows[0];
    // Its bytes are gone from the object store.
    objects.lost.add(keys?.r as string);
    if (keys?.p) objects.lost.add(keys.p);
    await publish("weekly-digest", "0.2.0");
    expect(await mirror.sweep()).toEqual({ ran: true, pushed: 1, failed: 1 });
    const doc = await mirrorDoc(broken);
    expect(doc).toMatchObject({ status: "failed", attempts: 1 });
    expect(String(doc?.lastError)).toMatch(/not in the object store/);
    // Not due yet: skipped. After the backoff: retried, attempts 2, no second audit row.
    expect(await mirror.sweep()).toEqual({ ran: true, pushed: 0, failed: 0 });
    clock = new Date(clock.getTime() + 61_000);
    expect(await mirror.sweep()).toEqual({ ran: true, pushed: 0, failed: 1 });
    expect(await mirrorDoc(broken)).toMatchObject({ status: "failed", attempts: 2 });
    expect((await audits("registry.mirror.failed")).length).toBe(1);
    const status = await admin.get("/v1/site/skills/registry/mirror");
    expect(status.json).toMatchObject({ failed: 1, pushed: 4 });
    expect((status.json as { failures: { name: string; attempts: number }[] }).failures).toEqual([
      expect.objectContaining({ name: "broken-bytes", attempts: 2 }),
    ]);
    // Retry now: due at once, audited.
    const retry = await admin.post("/v1/site/skills/registry/mirror/retry", {});
    expect(retry.json).toEqual({ versions: 1 });
    expect((await mirrorDoc(broken))?.nextAttemptAt).toBeUndefined();
    expect((await audits("registry.mirror.retried")).length).toBe(1);
    await h.admin.query(`UPDATE registry_versions SET suspended_at = now() WHERE id = $1`, [
      broken,
    ]);
  });

  it("stops on a remote failure, records it on the oldest pending version, and redacts the token", async () => {
    await setMirror(`${git.origin}/nowhere.git`);
    const result = await mirror.sweep();
    expect(result).toMatchObject({ ran: true, pushed: 0, failed: 1 });
    const failed = (
      await h.admin.query<{ mirror: { lastError: string } }>(
        `SELECT mirror FROM registry_versions WHERE mirror->>'status' = 'failed'
           AND mirror->>'url' LIKE '%nowhere%'`,
      )
    ).rows;
    expect(failed).toHaveLength(1);
    expect(failed[0]?.mirror.lastError).not.toContain(CREDS.token);
    const all = (
      await h.admin.query<{ m: string }>(`SELECT mirror::text AS m FROM registry_versions`)
    ).rows;
    expect(all.some((r) => r.m?.includes(CREDS.token))).toBe(false);
  });

  it("a new remote gets the whole catalog; an existing tag is never moved", async () => {
    const url = git.repo("second");
    await setMirror(url);
    clock = new Date(clock.getTime() + 7 * 3600_000);
    expect(await mirror.sweep()).toMatchObject({ ran: true, pushed: 4, failed: 0 });
    // Back to the first remote: already there, nothing rewritten (existing tags count as pushed).
    const first = path.join(git.root, "catalog.git");
    const head = execFileSync("git", ["rev-parse", "main"], { cwd: first, encoding: "utf8" });
    await setMirror(`${git.origin}/catalog.git`);
    expect(await mirror.sweep()).toMatchObject({ ran: true, failed: 0 });
    const pushedAgain = await audits("registry.mirror.pushed");
    expect(pushedAgain.filter((t) => t.existing === true).length).toBeGreaterThanOrEqual(3);
    const after = execFileSync("git", ["rev-list", "main"], { cwd: first, encoding: "utf8" });
    expect(after).toContain(head.trim());
  });

  it("withdraws a blocklisted version: never pushed again, out of catalog.json, history kept (review)", async () => {
    const url = `${git.origin}/catalog.git`;
    await setMirror(url);
    const qr = versionIds["quarterly-report@1.0.0"] as string;
    const hash = (
      await h.admin.query<{ runtime_hash: string }>(
        `SELECT runtime_hash FROM registry_versions WHERE id = $1`,
        [qr],
      )
    ).rows[0]?.runtime_hash;
    await h.admin.query(
      `INSERT INTO skill_blocklist (content_hash, reason, added_by) VALUES ($1, 'malware', $2)`,
      [hash, adminId],
    );
    const tagged = git.git("catalog", ["rev-parse", "quarterly-report/v1.0.0^{commit}"], {
      bare: true,
    });
    await publish("weekly-digest", "0.3.0");
    expect(await mirror.sweep()).toMatchObject({ ran: true, pushed: 1, failed: 0 });
    expect(await mirrorDoc(qr)).toMatchObject({
      status: "withdrawn",
      tag: "quarterly-report/v1.0.0",
    });
    // The tag and its commit stay (no rewrite); the new catalog.json no longer lists it.
    expect(
      git.git("catalog", ["rev-parse", "quarterly-report/v1.0.0^{commit}"], { bare: true }),
    ).toBe(tagged);
    const catalog = JSON.parse(git.git("catalog", ["show", "main:catalog.json"], { bare: true }));
    expect(Object.keys(catalog.skills["quarterly-report"].versions)).toEqual(["1.1.0"]);
    expect(catalog.skills["weekly-digest"].versions["0.3.0"]).toBeTruthy();
    expect((await admin.get("/v1/site/skills/registry/mirror")).json).toMatchObject({
      withdrawn: 1,
    });
    // A new remote never gets it.
    const fresh = git.repo("fresh");
    await setMirror(fresh);
    expect(await mirror.sweep()).toMatchObject({ ran: true, failed: 0 });
    expect(git.git("fresh", ["tag", "-l"], { bare: true })).not.toContain(
      "quarterly-report/v1.0.0",
    );
    // Off the blocklist: pending again, then pushed.
    await h.admin.query(`DELETE FROM skill_blocklist WHERE content_hash = $1`, [hash]);
    expect(await mirror.sweep()).toMatchObject({ ran: true, pushed: 1 });
    expect(await mirrorDoc(qr)).toMatchObject({ status: "pushed", url: fresh });
  });

  it("drops a revoked, withdrawn or suspended version from catalog.json with nothing to push (P2-10)", async () => {
    const repo = git.repo("retired");
    await setMirror(repo);
    expect(await mirror.sweep()).toMatchObject({ ran: true, failed: 0 });
    const listed = () =>
      JSON.parse(git.git("retired", ["show", "main:catalog.json"], { bare: true }))
        .skills as Record<string, { versions: Record<string, unknown> }>;
    expect(Object.keys(listed()["weekly-digest"]?.versions ?? {})).toEqual([
      "0.1.0",
      "0.2.0",
      "0.3.0",
    ]);
    // A Site admin revokes 1.1.0 (it is blocklisted and leaves the published states).
    const qrId = versionIds["quarterly-report@1.1.0"] as string;
    const skillId = (
      await h.admin.query<{ skill_id: string }>(
        `SELECT skill_id FROM registry_versions WHERE id = $1`,
        [qrId],
      )
    ).rows[0]?.skill_id;
    const kicked = kicks;
    const revoked = await admin.post(`/v1/site/skills/catalog/${skillId}/versions/1.1.0/revoke`, {
      note: "malware",
    });
    expect(revoked.status, JSON.stringify(revoked.json)).toBe(200);
    // The act kicks the mirror.
    expect(kicks).toBe(kicked + 1);
    await h.admin.query(`UPDATE registry_versions SET state = 'withdrawn' WHERE id = $1`, [
      versionIds["weekly-digest@0.1.0"],
    ]);
    await h.admin.query(`UPDATE registry_versions SET suspended_at = now() WHERE id = $1`, [
      versionIds["weekly-digest@0.2.0"],
    ]);
    const before = git.git("retired", ["rev-parse", "main"], { bare: true });
    expect(await mirror.sweep()).toEqual({ ran: true, pushed: 0, failed: 0 });
    expect(Object.keys(listed()["weekly-digest"]?.versions ?? {})).toEqual(["0.3.0"]);
    expect(Object.keys(listed()["quarterly-report"]?.versions ?? {})).toEqual(["1.0.0"]);
    const after = git.git("retired", ["rev-parse", "main"], { bare: true });
    expect(after).not.toBe(before);
    for (const key of ["quarterly-report@1.1.0", "weekly-digest@0.1.0", "weekly-digest@0.2.0"])
      expect(await mirrorDoc(versionIds[key] as string)).toMatchObject({
        url: repo,
        status: "withdrawn",
      });
    // Recorded: the next sweep writes no second commit.
    expect(await mirror.sweep()).toEqual({ ran: true, pushed: 0, failed: 0 });
    expect(git.git("retired", ["rev-parse", "main"], { bare: true })).toBe(after);
    // Lifting the suspension makes it pending again (its tag is already on the remote).
    await h.admin.query(`UPDATE registry_versions SET suspended_at = NULL WHERE id = $1`, [
      versionIds["weekly-digest@0.2.0"],
    ]);
    expect(await mirror.sweep()).toMatchObject({ ran: true, pushed: 1, failed: 0 });
    expect(await mirrorDoc(versionIds["weekly-digest@0.2.0"] as string)).toMatchObject({
      status: "pushed",
    });
    expect(Object.keys(listed()["weekly-digest"]?.versions ?? {})).toEqual(["0.2.0", "0.3.0"]);
  });

  it("refuses a version whose paths git reserves, naming the problem, and goes on (review)", async () => {
    const bad = zipSync({
      "SKILL.md": strToU8("---\nname: gitty\ndescription: d\n---\n"),
      "scripts/.gitattributes": strToU8("* text\n"),
    });
    const hash = sha256Hex(bad);
    const key = await ensureObject(blobs, bad, hash);
    const skill = await h.admin.query<{ id: string }>(
      `INSERT INTO registry_skills (name, summary) VALUES ('gitty', 'S.') RETURNING id`,
    );
    const r = await h.admin.query<{ id: string }>(
      `INSERT INTO registry_versions (skill_id, semver, seq, runtime_hash, package_hash,
         runtime_storage_key, runtime_size_bytes, manifest, provenance, source, scan, verdict,
         submitted_by, state, reviewed_by, approved_at)
       VALUES ($1, '1.0.0', 1, $2, $2, $3, $4, '{}', '{}', '{}', '{"findings": []}', 'pass', $5,
         'approved', $5, now()) RETURNING id`,
      [skill.rows[0]?.id, hash, key, bad.length, adminId],
    );
    await publish("weekly-digest", "0.4.0");
    expect(await mirror.sweep()).toMatchObject({ ran: true, pushed: 1, failed: 1 });
    expect(String((await mirrorDoc(r.rows[0]?.id as string))?.lastError)).toMatch(
      /not a valid package: .*\.gitattributes.*git_reserved/,
    );
    await h.admin.query(`UPDATE registry_versions SET suspended_at = now() WHERE id = $1`, [
      r.rows[0]?.id,
    ]);
  });

  const PATH = "/v1/site/skills/registry/mirror";
  const status = async () => (await admin.get(PATH)).json as Record<string, unknown>;
  const commits = (repo: string) =>
    execFileSync("git", ["rev-list", "--all"], {
      cwd: path.join(git.root, `${repo}.git`),
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean);

  it("is set up in the console alone; the token is sealed and bound to the address (KOBE-1193 ac-1)", async () => {
    helm = null;
    const url = git.repo("console");
    const wrong = await admin.put(PATH, { enabled: true, url, token: "not-the-token-1" });
    expect(wrong.status, JSON.stringify(wrong.json)).toBe(200);
    expect(await mirror.sweep()).toMatchObject({ ran: true, pushed: 0, failed: 1 });
    expect((await admin.put(PATH, { enabled: true, url, token: CREDS.token })).status).toBe(200);
    clock = new Date(clock.getTime() + 7 * 3600_000);
    const swept = await mirror.sweep();
    expect(swept).toMatchObject({ ran: true, failed: 0 });
    expect(swept.ran && swept.pushed).toBeGreaterThan(0);
    const s = await status();
    expect(s).toMatchObject({
      ready: true,
      public: false,
      confirmPublic: false,
      token: { from: "console", username: "x-access-token" },
    });
    expect(JSON.stringify(s)).not.toContain(CREDS.token);
    const row = await h.admin.query<{ t: string }>(`SELECT b::text AS t FROM skill_backup b`);
    expect(row.rows[0]?.t).not.toContain(CREDS.token);
    expect(await audits("registry.mirror.token_changed")).toEqual([
      { host: "localhost", signIn: "set" },
      { host: "localhost", signIn: "set" },
    ]);
    // Another address never gets the token.
    const before = git.requests.length;
    expect((await admin.put(PATH, { enabled: true, url: git.repo("other") })).status).toBe(200);
    expect(await mirror.sweep()).toEqual({ ran: false, reason: "not_ready" });
    expect(git.requests.length).toBe(before);
    expect(await status()).toMatchObject({ missing: ["token"], token: null });
  });

  it("the chart's token keeps working until the console has one, and after that is removed (ac-2)", async () => {
    helm = CREDS;
    const url = `${git.origin}/console.git`;
    await setMirror(url);
    expect(await status()).toMatchObject({ ready: true, token: { from: "helm" } });
    await publish("quarterly-report", "3.0.0");
    expect(await mirror.sweep()).toMatchObject({ ran: true, pushed: 1, failed: 0 });
    await admin.put(PATH, { enabled: true, url, token: "another-token-9" });
    expect(await status()).toMatchObject({ token: { from: "console" } });
    await admin.put(PATH, { enabled: true, url, token: null });
    expect(await status()).toMatchObject({ token: { from: "helm" } });
  });

  it("a public repository gets nothing until a Site admin says so (ac-4); nothing is forced (ac-5)", async () => {
    const url = git.repo("open");
    await admin.put(PATH, { enabled: true, url });
    expect(await mirror.sweep()).toEqual({ ran: false, reason: "public" });
    expect(commits("open")).toEqual([]);
    expect(await status()).toMatchObject({ public: true, confirmPublic: true });
    const confirm = `${PATH}/confirm-public`;
    expect((await member.post(confirm, { url })).status).toBe(403);
    expect((await admin.post(confirm, { url: `${git.origin}/console.git` })).status).toBe(409);
    expect((await admin.post(confirm, { url })).status).toBe(200);
    expect(await audits("registry.mirror.public_confirmed")).toEqual([{ url }]);
    const first = await mirror.sweep();
    expect(first.ran && first.pushed).toBeGreaterThan(0);
    expect(await status()).toMatchObject({ public: true, confirmPublic: false });
    const then = commits("open");
    await publish("quarterly-report", "3.1.0");
    expect(await mirror.sweep()).toMatchObject({ ran: true, pushed: 1, failed: 0 });
    expect(commits("open")).toEqual(expect.arrayContaining(then));
  });

  it("refuses a repository that Kaiju gets skills from, both ways round (ac-3)", async () => {
    const source = (
      await h.admin.query<{ id: string; url: string }>(`SELECT id, url FROM skill_repos`)
    ).rows[0] as { id: string; url: string };
    const same = source.url.replace(/\.git$/, "").replace("KaijuSiteSkills", "kaijusiteskills");
    expect(same).not.toBe(source.url);
    for (const url of [source.url, `${same}/`]) {
      const r = await admin.put(PATH, { enabled: true, url });
      expect(r.status, url).toBe(409);
      expect(r.json).toMatchObject({ code: "is_source" });
    }
    const url = "https://git.skills-host.test/backup.git";
    expect((await admin.put(PATH, { enabled: true, url })).status).toBe(200);
    const back = await admin.patch(`/v1/site/skill-repos/${source.id}`, { url });
    expect(back.status).toBe(409);
    expect(back.json).toMatchObject({ code: "is_backup" });
  });

  it("restores Catalog skills as the Site admin's drafts, also while the backup is off (KOBE-1195)", async () => {
    await publish("restore-me", "1.0.0");
    await publish("still-here", "1.0.0");
    const url = git.repo("restore");
    await setMirror(url);
    await mirror.sweep();
    await admin.put("/v1/site/skills/registry/settings", { mirror: { enabled: false, url } });
    // As on a new Site, whose Catalog doesn't have it.
    await h.admin.query(
      `UPDATE registry_skills SET name = 'renamed-away' WHERE name = 'restore-me'`,
    );
    const team = randomUUID();
    await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, 'restore', 'Restore')`, [
      team,
    ]);
    await h.admin.query(
      `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member')`,
      [team, adminId],
    );
    const before = admin.team;
    await admin.put("/v1/me/teams/active", { teamId: team });
    admin.team = team;
    try {
      const list = await admin.get(`${MIRROR}/skills`);
      expect(list.status, JSON.stringify(list.json)).toBe(200);
      const named = (n: string) =>
        (list.json.skills as { name: string }[]).find((s) => s.name === n);
      expect(named("restore-me")).toMatchObject({ semver: "1.0.0", exists: false, problem: null });
      expect(named("still-here")).toMatchObject({ exists: true });
      const back = await admin.post(`${MIRROR}/restore`, { names: ["restore-me", "still-here"] });
      expect(back.status, JSON.stringify(back.json)).toBe(200);
      expect(back.json.skills).toMatchObject([
        { name: "restore-me", draftId: expect.any(String) },
        { name: "still-here", draftId: null },
      ]);
      const drafts = await h.admin.query(
        `SELECT team_id, owner_user_id, name, started_from, shared FROM skill_drafts WHERE team_id = $1`,
        [team],
      );
      expect(drafts.rows).toEqual([
        {
          team_id: team,
          owner_user_id: adminId,
          name: "restore-me",
          started_from: "backup",
          shared: false,
        },
      ]);
      expect(await audits("registry.mirror.restored")).toMatchObject([
        { teamId: team, name: "restore-me" },
      ]);
      helm = null;
      expect((await admin.get(`${MIRROR}/skills`)).json.code).toBe("no_backup");
    } finally {
      helm = CREDS;
      admin.team = before;
    }
    expect((await member.get(`${MIRROR}/skills`)).status).toBe(403);
    expect((await member.post(`${MIRROR}/restore`, { names: ["x"] })).status).toBe(403);
  });

  it("is for Site admins only", async () => {
    expect(
      (await member.put(PATH, { enabled: true, url: `${git.origin}/console.git` })).status,
    ).toBe(403);
    expect((await member.get("/v1/site/skills/registry/mirror")).status).toBe(403);
    expect((await member.post("/v1/site/skills/registry/mirror/retry", {})).status).toBe(403);
    await setMirror(null);
    expect((await admin.post("/v1/site/skills/registry/mirror/retry", {})).status).toBe(409);
  });
});
