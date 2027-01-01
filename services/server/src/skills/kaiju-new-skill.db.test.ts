import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { KAIJU_SKILL_NAMES } from "@kaiju/protocol";
import { strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultSyncOnce } from "./default-sync.js";
import { KAIJU_PACKAGES_DIR, loadKaijuPackages } from "./kaiju-packages.js";
import { seedKaijuSkills } from "./kaiju-seed.js";
import { catalogNameRefusal } from "./quick-setup/catalog-publish.js";
import { submissionRight } from "./registry/maintainers.js";
import { sha256Hex } from "./storage.js";
import { publishAs } from "../testing/app-launch-fixtures.js";
import { RawBody } from "../testing/browser.js";
import { catalogSeed } from "../testing/catalog-seed.js";
import { MemoryMailer } from "../testing/mailer.js";
import { MemoryObjects } from "../testing/memory-objects.js";
import { RunFixture, type RunWorld } from "../testing/run-fixture.js";

/**
 * KOBE-1186: Kaiju gains a skill by shipping its package: no migration and no name in code. The
 * skills a Site already has stay as they are, whoever holds the new name keeps it, and from then
 * on nobody else can take it.
 */
const NEW = "meeting-notes";
const TAKEN = "release-notes";
const objects = new MemoryObjects();
const blobs = { objects, prefix: "kaiju/" };
const quiet = { info() {}, warn() {}, error() {} };
const f = new RunFixture();
let dir = "";
let plain: RunWorld;
let holder: RunWorld;
let holderHash = "";

async function addPackage(name: string) {
  await mkdir(path.join(dir, name));
  await writeFile(
    path.join(dir, name, "SKILL.md"),
    `---\nname: ${name}\ndescription: A new Kaiju skill.\n---\nDo the work.\n`,
  );
  await writeFile(
    path.join(dir, name, "kaiju.skill.yaml"),
    `apiVersion: kobe.dev/skill/v1\nname: ${name}\nversion: 1.0.0\nsummary: New.\nlicense: Apache-2.0\n`,
  );
}

const seed = async () =>
  seedKaijuSkills({ db: f.fx.db, blobs, log: quiet, packages: await loadKaijuPackages(dir) });

const sync = async () => {
  const deps = {
    database: f.fx.replica(0).deps.database,
    log: quiet,
    mailer: new MemoryMailer(),
    publicUrl: "https://kaiju.test",
  };
  while (((await defaultSyncOnce(deps)) ?? 0) > 0);
};

/** The first skills' rows, versions, tags and installs, as stored. */
const firstSkills = async () =>
  (
    await f.fx.admin.query(
      `SELECT to_jsonb(s) AS skill,
         (SELECT jsonb_agg(to_jsonb(v) ORDER BY v.id) FROM registry_versions v WHERE v.skill_id = s.id) AS versions,
         (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.tag_id) FROM registry_skill_tags t WHERE t.skill_id = s.id) AS tags,
         (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.team_id) FROM team_skill_installs i WHERE i.skill_id = s.id) AS installs
       FROM registry_skills s WHERE s.name = ANY($1) ORDER BY s.name`,
      [[...KAIJU_SKILL_NAMES]],
    )
  ).rows;

const zipNamed = (name: string) =>
  new RawBody(
    zipSync({ "SKILL.md": strToU8(`---\nname: ${name}\ndescription: Ours\n---\nours\n`) }),
    "application/zip",
  );

async function bundleNamed(w: RunWorld, name: string) {
  const b = f.on(0, w.owner);
  const created = await b.post("/v1/agents", {
    scope: "team",
    frontmatter: { name: `A ${randomUUID().slice(0, 8)}`, skills: [name] },
    prompt: "You use skills.",
  });
  expect(created.status, JSON.stringify(created.json)).toBe(201);
  const id = created.json.agent.id as string;
  expect((await publishAs(f, w.owner, id)).status).toBe(201);
  const thread = await b.post("/v1/threads", { agent_id: id });
  const ws = await f.connect(w, 0);
  const run = await f.message(w.owner, thread.json.thread_id as string, "hello");
  const start = await ws.started(run);
  ws.reply(start, "ok");
  await f.until(w.team, run, "completed");
  ws.kill();
  return start.config?.skill_bundles?.find((s) => s.name === name)?.sha256;
}

beforeAll(async () => {
  await f.setup({ blobs });
  dir = await mkdtemp(path.join(tmpdir(), "kaiju-new-skill-"));
  await cp(KAIJU_PACKAGES_DIR, dir, { recursive: true });
  plain = await f.world();
  holder = await f.world();
  const rows = catalogSeed(() => f.fx.admin);
  const own = await rows.teamSkill(holder.team, holder.owner.id, NEW);
  holderHash = await rows.addVersion(holder.team, holder.owner.id, own, NEW, 1);
  await f.fx.admin.query(
    `INSERT INTO registry_skills (name, summary) VALUES ($1, 'A maintainer''s.')`,
    [TAKEN],
  );
  await seed();
  await sync();
}, 120_000);

afterAll(async () => {
  await f.teardown();
  await rm(dir, { recursive: true, force: true });
});

describe("a skill Kaiju adds later (KOBE-1186)", () => {
  it("is published and installed from its package alone; the first skills stay unchanged (ac-1, ac-4)", async () => {
    const before = await firstSkills();
    expect(before).toHaveLength(KAIJU_SKILL_NAMES.length);
    await addPackage(NEW);
    await addPackage(TAKEN);
    const results = await seed();
    await sync();
    expect(results.filter((r) => r.action !== "unchanged")).toEqual([
      { name: NEW, semver: "1.0.0", action: "created" },
      { name: TAKEN, semver: "1.0.0", action: "skipped_name_taken" },
    ]);
    expect(await firstSkills()).toEqual(before);
    const installs = await f.fx.admin.query(
      `SELECT i.team_id, i.by_kobe FROM team_skill_installs i JOIN registry_skills s ON s.id = i.skill_id
        WHERE s.name = $1 AND s.publisher = 'kaiju'`,
      [NEW],
    );
    expect(installs.rows).toEqual([{ team_id: plain.team, by_kobe: true }]);
  });

  it("never takes a name over: the Catalog's and a Workspace's own skill keep it (ac-2)", async () => {
    const { rows } = await f.fx.admin.query(
      `SELECT publisher::text, summary FROM registry_skills WHERE name = $1`,
      [TAKEN],
    );
    expect(rows).toEqual([{ publisher: "maintainer", summary: "A maintainer's." }]);
    const audits = await f.fx.admin.query(
      `SELECT target ->> 'name' AS name FROM audit_log WHERE action = 'skill.kaiju.name_taken'`,
    );
    expect(audits.rows).toEqual([{ name: TAKEN }]);
    const shipped = (await loadKaijuPackages(dir)).find((p) => p.name === NEW);
    expect(await bundleNamed(plain, NEW)).toBe(sha256Hex(shipped?.bundle.zip ?? new Uint8Array()));
    expect(await bundleNamed(holder, NEW)).toBe(holderHash);
  });

  it("is then Kaiju's alone: no upload, rename, submission or placement takes the name (ac-3)", async () => {
    const fresh = await f.world();
    await f.fx.admin.query(
      `DELETE FROM team_skill_installs i USING registry_skills s
        WHERE s.id = i.skill_id AND s.name = $1 AND i.team_id = $2`,
      [NEW, fresh.team],
    );
    for (const scope of ["team", "personal"]) {
      const res = await f.on(0, fresh.owner).post(`/v1/skills?scope=${scope}`, zipNamed(NEW));
      expect([res.status, res.json.code], scope).toEqual([409, "reserved_name"]);
    }
    expect(await submissionRight(f.fx.db, NEW, fresh.owner.id)).toMatchObject({
      ok: false,
      code: "reserved",
    });
    const placed = await f.fx.db.transaction((tx) => catalogNameRefusal(tx, NEW));
    expect(placed?.code).toBe("reserved_name");
  });
});
