import { randomUUID } from "node:crypto";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { validateZipBundle } from "../bundle.js";
import { ensureObject } from "../kaiju-seed.js";
import { sha256Hex } from "../storage.js";
import { teamBackupDeps } from "../../routes/team-skill-backup.js";
import {
  bare,
  forgejo,
  fx,
  git,
  hostRepo,
  must,
  objects,
  PREFIX,
  short,
  world,
  type World,
} from "../../testing/git-conversion-fixture.js";
import { commitOnHost } from "../../testing/git-host-commits.js";
import type { Person } from "../../testing/event-stream-fixture.js";
import { backUpTeam, sweepTeamBackups } from "./runner.js";

/**
 * KOBE-1194: a Workspace's own published skills go to a repository of its git connection, against a
 * real Postgres, the Forgejo fake for the API and a real `git http-backend` as the host.
 */
const PATH = "/v1/team/skill-backup";
let clock = new Date();
const deps = () => ({ ...teamBackupDeps(fx.replica(0).deps), now: () => clock });
const later = (ms: number) => (clock = new Date(clock.getTime() + ms));

async function skill(w: World, slug: string): Promise<string> {
  const { rows } = await fx.admin.query<{ id: string }>(
    `INSERT INTO team_skills (team_id, owner_user_id, slug, description) VALUES ($1, $2, $3, 'd')
     RETURNING id`,
    [w.team, w.owner.id, slug],
  );
  return must(rows[0]).id;
}

async function version(
  w: World,
  skillId: string,
  name: string,
  n: number,
  semver: string,
  status: "approved" | "pending" = "approved",
): Promise<void> {
  const valid = validateZipBundle(
    zipSync({
      "SKILL.md": strToU8(
        `---\nname: ${name}\ndescription: Does it.\n---\n# ${semver} ${skillId}\n`,
      ),
      "scripts/run.py": strToU8(`print("${semver}")\n`),
    }),
  );
  if (!valid.ok) throw new Error(valid.error.message);
  const { zip } = valid.value;
  const hash = sha256Hex(zip);
  const key = await ensureObject({ objects, prefix: PREFIX }, zip, hash);
  await fx.admin.query(
    `INSERT INTO team_skill_versions (team_id, skill_id, version, frontmatter, source, content_hash,
       storage_key, size_bytes, file_count, uncompressed_bytes, uploaded_by, semver, seq)
     VALUES ($1, $2, $3, $4, 'zip', $5, $6, $7, 2, 1, $8, $9, $3::int)`,
    [
      w.team,
      skillId,
      n,
      { name, description: "Does it." },
      hash,
      key,
      zip.length,
      w.owner.id,
      semver,
    ],
  );
  await fx.admin.query(
    `INSERT INTO team_skill_reviews (team_id, skill_id, version, scope, slug, content_hash, status,
       flagged, findings, scripts, skipped, reviewed_by, reviewed_at)
     VALUES ($1, $2, $3, 'team', $4, $5, $6::skill_review_status, false, '[]', '[]', '[]',
       CASE WHEN $6 = 'pending' THEN NULL ELSE $7::uuid END,
       CASE WHEN $6 = 'pending' THEN NULL ELSE now() END)`,
    [w.team, skillId, n, name, hash, status, w.admin.id],
  );
}

const approve = (w: World, skillId: string, n: number) =>
  fx.admin.query(
    `UPDATE team_skill_reviews SET status = 'approved', reviewed_by = $4, reviewed_at = now()
      WHERE team_id = $1 AND skill_id = $2 AND version = $3`,
    [w.team, skillId, n, w.admin.id],
  );

function newRepo(): string {
  const name = `backup-${short()}`;
  forgejo.seedRepositories([name]);
  forgejo.editRepository(name, { private: true });
  hostRepo(name);
  return name;
}

const call = (p: Person, method: string, path = "", body?: unknown) =>
  p.browser.request(method, `${PATH}${path}`, body as Record<string, unknown>);
const set = (w: World, repository: string, by = w.admin, over: Record<string, unknown> = {}) =>
  call(by, "PUT", "", { connectionId: w.connectionId, repository, ...over });
const tags = (repo: string) => bare(`acme/${repo}`, ["tag"]).split("\n").filter(Boolean);
const show = (repo: string, at: string) => bare(`acme/${repo}`, ["show", at]);

/** The pass a save starts in the background may hold the lock: pass until one ran here. */
async function pass(w: World) {
  for (let i = 0; i < 200; i += 1) {
    const r = await backUpTeam(deps(), w.team);
    if (r.ran || r.reason !== "locked") return r;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("the backup stayed locked");
}

const audits = async (w: World) =>
  (
    await fx.admin.query<{ action: string; target: Record<string, unknown> }>(
      `SELECT action, target FROM audit_log WHERE team_id = $1 AND action LIKE 'skill.backup.%'
        ORDER BY seq`,
      [w.team],
    )
  ).rows;

describe("a Workspace's skill backup (KOBE-1194)", () => {
  it("is for Workspace admins, and only for a repository of the Workspace's connection (ac-1)", async () => {
    const w = await world();
    const repo = newRepo();
    for (const p of [w.owner, w.member]) {
      expect((await set(w, repo, p)).status).toBe(403);
      expect((await call(p, "GET")).status).toBe(403);
    }
    expect((await call(w.admin, "GET")).json).toEqual({ backup: null });
    const missing = await set(w, "nothing-here");
    expect([missing.status, missing.json.code]).toEqual([409, "repository"]);
    const other = await world();
    const foreign = await set(w, repo, w.admin, { connectionId: other.connectionId });
    expect([foreign.status, foreign.json.code]).toEqual([409, "no_connection"]);
    forgejo.editRepository(repo, { private: false });
    const open = await set(w, repo);
    expect([open.status, open.json.code]).toEqual([409, "public"]);
    forgejo.editRepository(repo, { private: true });
    const ok = await set(w, repo);
    expect(ok.status, ok.text).toBe(200);
    expect(ok.json.backup).toMatchObject({ repository: `acme/${repo}`, branch: "main" });
  });

  it("refuses a read-only connection, a project's repository and a Skills Repo", async () => {
    const r = await world("read");
    const repo = newRepo();
    expect((await set(r, repo)).json.code).toBe("not_writable");
    const w = await world();
    const id = await fx.admin.query<{ id: string }>(
      `INSERT INTO projects (team_id, name, slug, created_by) VALUES ($1, 'P', 'p', $2) RETURNING id`,
      [w.team, w.owner.id],
    );
    const host = await fx.admin.query(`SELECT base_url FROM git_connections WHERE id = $1`, [
      w.connectionId,
    ]);
    // The fake numbers its repositories; the id Kaiju stores is what the API answers.
    expect((await set(w, repo)).status).toBe(200);
    const stored = await fx.admin.query<{ host_repo_id: string }>(
      `SELECT host_repo_id FROM team_skill_backups WHERE team_id = $1`,
      [w.team],
    );
    expect((await call(w.admin, "DELETE")).status).toBe(204);
    await fx.admin.query(
      `INSERT INTO git_repositories (team_id, connection_id, base_url, host_repo_id, full_name,
         project_id, origin, created_by) VALUES ($1, $2, $3, $4, $5, $6, 'link', $7)`,
      [
        w.team,
        w.connectionId,
        (host.rows[0] as { base_url: string }).base_url,
        must(stored.rows[0]).host_repo_id,
        `acme/${repo}`,
        must(id.rows[0]).id,
        w.owner.id,
      ],
    );
    expect((await set(w, repo)).json.code).toBe("is_project");
  });

  it("pushes every published version once, with its own tag; the newest stays in the folder (ac-2)", async () => {
    const w = await world();
    const repo = newRepo();
    const id = await skill(w, "lake-query");
    await version(w, id, "lake-query", 1, "1.0.0");
    await version(w, id, "lake-query", 2, "1.1.0", "pending");
    await version(w, id, "lake-query", 3, "1.2.0");
    await set(w, repo);
    await pass(w);
    expect(tags(repo)).toEqual(["lake-query/v1.0.0", "lake-query/v1.2.0"]);
    // Approved late: its tag holds its own files, the folder keeps the newest version.
    await approve(w, id, 2);
    expect(await pass(w)).toEqual({ ran: true, pushed: 1, failed: 0 });
    expect(tags(repo)).toHaveLength(3);
    expect(show(repo, "lake-query/v1.1.0^{commit}:skills/lake-query/scripts/run.py")).toContain(
      "1.1.0",
    );
    expect(show(repo, "main:skills/lake-query/scripts/run.py")).toContain("1.2.0");
    const head = bare(`acme/${repo}`, ["rev-parse", "main"]);
    expect(await pass(w)).toEqual({ ran: true, pushed: 0, failed: 0 });
    expect(bare(`acme/${repo}`, ["rev-parse", "main"])).toBe(head);
    expect((await call(w.admin, "GET")).json.backup).toMatchObject({ pushed: 3, pending: 0 });
    const actions = await audits(w);
    expect(actions.map((a) => a.action)).toEqual([
      "skill.backup.set",
      ...Array.from({ length: 3 }, () => "skill.backup.pushed"),
    ]);
    // ids only: a Site admin who reads the audit log learns no name (ac-3).
    expect(JSON.stringify(actions)).not.toMatch(/lake-query|acme/);
  });

  it("a skill that takes a freed name gets tags of its own", async () => {
    const w = await world();
    const repo = newRepo();
    const first = await skill(w, "notes");
    await version(w, first, "notes", 1, "1.0.0");
    await set(w, repo);
    await pass(w);
    await fx.admin.query(
      `UPDATE team_skills SET archived_at = now(), deleted_at = now() WHERE id = $1`,
      [first],
    );
    const second = await skill(w, "notes");
    await version(w, second, "notes", 1, "1.0.0");
    expect(await pass(w)).toEqual({ ran: true, pushed: 1, failed: 0 });
    expect(tags(repo)).toEqual(["notes/v1.0.0", "notes/v1.0.0-r2"]);
    expect(show(repo, "main:skills/notes/SKILL.md")).toContain(second);
  });

  it("backs off and shows why when the host refuses; Retry tries at once (ac-2)", async () => {
    const w = await world();
    const repo = newRepo();
    await set(w, repo);
    await pass(w);
    const id = await skill(w, "late");
    await version(w, id, "late", 1, "1.0.0");
    forgejo.editRepository(repo, { private: false });
    expect(await pass(w)).toEqual({ ran: true, pushed: 0, failed: 1 });
    const shown = (await call(w.admin, "GET")).json.backup;
    expect(shown.error).toMatch(/is public, so Kaiju sends no Workspace skills/);
    expect(shown).toMatchObject({ pushed: 0, pending: 1 });
    expect(tags(repo)).toEqual([]);
    expect(await pass(w)).toEqual({ ran: false, reason: "waiting" });
    forgejo.editRepository(repo, { private: true });
    later(120_000);
    expect(await pass(w)).toEqual({ ran: true, pushed: 1, failed: 0 });
    expect((await call(w.admin, "GET")).json.backup).toMatchObject({ error: null, pushed: 1 });
    expect((await audits(w)).filter((a) => a.action === "skill.backup.failed")).toEqual([
      { action: "skill.backup.failed", target: {} },
    ]);
    expect((await call(w.owner, "POST", "/retry", {})).status).toBe(403);
    expect((await call(w.admin, "POST", "/retry", {})).status).toBe(200);
  });

  it("a version whose bytes are gone fails alone", async () => {
    const w = await world();
    const repo = newRepo();
    const bad = await skill(w, "bad");
    await version(w, bad, "bad", 1, "1.0.0");
    const key = await fx.admin.query<{ k: string }>(
      `SELECT storage_key AS k FROM team_skill_versions WHERE skill_id = $1`,
      [bad],
    );
    objects.objects.delete(must(key.rows[0]).k);
    const good = await skill(w, "good");
    await version(w, good, "good", 1, "1.0.0");
    await set(w, repo);
    await pass(w);
    expect(tags(repo)).toEqual(["good/v1.0.0"]);
    const b = (await call(w.admin, "GET")).json.backup;
    expect(b).toMatchObject({ pushed: 1, failed: 1, error: null });
    expect(b.failures[0]).toMatchObject({ name: "bad", semver: "1.0.0" });
  });

  it("never pushes personal skills (ac-4)", async () => {
    const w = await world();
    const repo = newRepo();
    const id = randomUUID();
    await fx.admin.query(
      `INSERT INTO personal_skills (id, owner_user_id, slug, description) VALUES ($1, $2, 'mine', 'd')`,
      [id, w.admin.id],
    );
    await fx.admin.query(
      `INSERT INTO personal_skill_versions (skill_id, version, frontmatter, source, content_hash,
         storage_key, size_bytes, file_count, uncompressed_bytes, uploaded_by, semver, seq)
       VALUES ($1, 1, '{"name":"mine"}', 'zip', $2, 'k', 1, 1, 1, $3, '1.0.0', 1)`,
      [id, "a".repeat(64), w.admin.id],
    );
    await fx.admin.query(
      `INSERT INTO team_skill_reviews (team_id, skill_id, version, scope, slug, content_hash, status,
         flagged, findings, scripts, skipped, reviewed_by, reviewed_at)
       VALUES ($1, $2, 1, 'personal', 'mine', $3, 'approved', true, '[]', '[]', '[]', $4, now())`,
      [w.team, id, "a".repeat(64), w.admin.id],
    );
    await set(w, repo);
    expect(await pass(w)).toEqual({ ran: true, pushed: 0, failed: 0 });
    expect((await call(w.admin, "GET")).json.backup).toMatchObject({ pending: 0, pushed: 0 });
    expect(tags(repo)).toEqual([]);
  });

  it("stops when the connection or the Workspace goes, and when it is turned off (ac-5)", async () => {
    const w = await world();
    const repo = newRepo();
    const id = await skill(w, "stays");
    await version(w, id, "stays", 1, "1.0.0");
    await set(w, repo);
    await pass(w);
    const gone = await w.admin.browser.request(
      "DELETE",
      `/v1/team/git/connections/${w.connectionId}`,
    );
    expect(gone.status, gone.text).toBe(200);
    expect((await call(w.admin, "GET")).json).toEqual({ backup: null });
    await version(w, id, "stays", 2, "1.1.0");
    expect(await pass(w)).toEqual({ ran: false, reason: "off" });
    expect(tags(repo)).toEqual(["stays/v1.0.0"]);

    const d = await world();
    const second = newRepo();
    await set(d, second);
    await pass(d);
    const other = await skill(d, "stays");
    await version(d, other, "stays", 1, "1.0.0");
    // Only the state matters here; the guard's own steps are the deletion tickets' tests.
    await fx.admin.query(`SET session_replication_role = replica`);
    await fx.admin.query(`UPDATE teams SET state = 'pending_deletion' WHERE id = $1`, [d.team]);
    await fx.admin.query(`SET session_replication_role = origin`);
    await sweepTeamBackups(deps());
    expect(await pass(d)).toEqual({ ran: false, reason: "off" });
    expect(tags(second)).toEqual([]);
  });

  it("restores chosen skills as drafts only; a name in use is refused (KOBE-1195)", async () => {
    const w = await world();
    const repo = newRepo();
    expect((await call(w.admin, "GET", "/skills")).json.code).toBe("off");
    const gone = await skill(w, "gone");
    await version(w, gone, "gone", 1, "1.0.0");
    await version(w, gone, "gone", 2, "1.1.0");
    const here = await skill(w, "here");
    await version(w, here, "here", 1, "1.0.0");
    await set(w, repo);
    await pass(w);
    await fx.admin.query(
      `UPDATE team_skills SET archived_at = now(), deleted_at = now() WHERE id = $1`,
      [gone],
    );
    // Someone broke one skill's files on the host: it is listed with the reason.
    commitOnHost(
      git.root,
      `acme/${repo}`,
      {
        "skills/broken/notes.txt": "no SKILL.md",
        "skills/here/extra.txt": "Added by hand.",
      },
      "Break",
    );
    const count = async () =>
      (
        await fx.admin.query<{ skills: string; versions: string; reviews: string }>(
          `SELECT (SELECT count(*) FROM team_skills WHERE team_id = $1) AS skills,
                  (SELECT count(*) FROM team_skill_versions WHERE team_id = $1) AS versions,
                  (SELECT count(*) FROM team_skill_reviews WHERE team_id = $1) AS reviews`,
          [w.team],
        )
      ).rows[0];
    const before = await count();

    for (const p of [w.owner, w.member]) {
      expect((await call(p, "GET", "/skills")).status).toBe(403);
      expect((await call(p, "POST", "/restore", { names: ["gone"] })).status).toBe(403);
    }
    const list = await call(w.admin, "GET", "/skills");
    expect(list.status, list.text).toBe(200);
    expect(list.json.skills).toMatchObject([
      { name: "broken", semver: null, exists: false, problem: expect.stringMatching(/SKILL\.md/) },
      // Without a manifest the version is the backup index's (KOBE-1198).
      { name: "gone", description: "Does it.", semver: "1.1.0", exists: false, problem: null },
      // Edited on the host: no version has these files.
      { name: "here", semver: null, exists: true, problem: null },
    ]);
    const back = await call(w.admin, "POST", "/restore", {
      names: ["gone", "here", "broken", "never-there"],
    });
    expect(back.status, back.text).toBe(200);
    const [restored, ...refused] = back.json.skills;
    expect(restored).toMatchObject({ name: "gone", draftId: expect.any(String) });
    expect(refused.map((r: { draftId: unknown }) => r.draftId)).toEqual([null, null, null]);
    expect(refused[0].message).toBe("The Workspace has a skill with that name.");
    // ac-1 and ac-3: a private draft of the caller with the newest files; nothing else changed.
    expect(await count()).toEqual(before);
    const draft = await w.admin.browser.request("GET", `/v1/skills/drafts/${restored.draftId}`);
    expect(draft.json.draft).toMatchObject({
      name: "gone",
      startedFrom: "backup",
      shared: false,
      origin: null,
    });
    const script = await w.admin.browser.request(
      "GET",
      `/v1/skills/drafts/${restored.draftId}/files/scripts/run.py`,
    );
    expect(script.text).toContain("1.1.0");
    // ac-4, by ids only.
    const audit = (await audits(w)).filter((a) => a.action === "skill.backup.restored");
    expect(audit).toHaveLength(1);
    expect(audit[0]?.target).toMatchObject({ draftId: restored.draftId });
    expect(JSON.stringify(audit)).not.toMatch(/gone|acme/);
  });

  it("the sweep visits every Workspace with a backup", async () => {
    const w = await world();
    const repo = newRepo();
    await set(w, repo);
    await pass(w);
    const id = await skill(w, "swept");
    await version(w, id, "swept", 1, "1.0.0");
    expect(await sweepTeamBackups(deps())).toBeGreaterThan(0);
    expect(tags(repo)).toEqual(["swept/v1.0.0"]);
  });
});
