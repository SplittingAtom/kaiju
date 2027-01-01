import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { KAIJU_PACKAGES_DIR, readKaijuPackage } from "./kaiju-packages.js";
import { seedKaijuSkills } from "./kaiju-seed.js";
import { MemoryObjects } from "../testing/memory-objects.js";
import { RunFixture } from "../testing/run-fixture.js";

/**
 * KOBE-620, KOBE-833: a Site whose catalog already has a non-Kaiju skill named `kaiju-guide`
 * (migration 0263 lets it keep the name, as 0208 did for the guide's pre-rename name) gets no Kaiju
 * `kaiju-guide`: the seed skips it with a warning, never fails (so server starts don't retry it),
 * and the other Kaiju skills publish as usual.
 */
const objects = new MemoryObjects();
const blobs = { objects, prefix: "kaiju/" };
const f = new RunFixture();
const warnings: string[] = [];
const log = {
  info() {},
  error() {},
  warn: ((_o: unknown, msg?: string) => {
    warnings.push(msg ?? "");
  }) as never,
};

beforeAll(async () => {
  await f.setup({ blobs });
  await f.fx.admin.query(
    `INSERT INTO registry_skills (name, summary) VALUES ('kaiju-guide', 'A maintainer''s guide.')`,
  );
});

afterAll(async () => {
  await f.teardown();
});

describe("kaiju-guide name already taken (KOBE-620, KOBE-833)", () => {
  it("skips Kaiju's kaiju-guide with a warning and publishes the others", async () => {
    const packages = [
      await readKaijuPackage(KAIJU_PACKAGES_DIR, "kaiju-guide"),
      await readKaijuPackage(KAIJU_PACKAGES_DIR, "charts"),
    ];
    const results = await seedKaijuSkills({ db: f.fx.db, blobs, log, packages });
    expect(results.map((r) => [r.name, r.action])).toEqual([
      ["kaiju-guide", "skipped_name_taken"],
      ["charts", "created"],
    ]);
    expect(warnings.some((w) => /kaiju-guide|name is taken/.test(w))).toBe(true);
    const again = await seedKaijuSkills({ db: f.fx.db, blobs, log, packages });
    expect(again.map((r) => r.action)).toEqual(["skipped_name_taken", "unchanged"]);
    // Reported once to the audit log, not at every start (KOBE-1186).
    const audits = await f.fx.admin.query(
      `SELECT a.actor_kind, a.target ->> 'name' AS name,
              (SELECT s.name FROM registry_skills s WHERE s.id::text = a.target ->> 'heldBySkillId') AS held
         FROM audit_log a WHERE a.action = 'skill.kaiju.name_taken'`,
    );
    expect(audits.rows).toEqual([
      { actor_kind: "system", name: "kaiju-guide", held: "kaiju-guide" },
    ]);
    const rows = await f.fx.admin.query<{ name: string; publisher: string; versions: number }>(
      `SELECT s.name, s.publisher::text,
              (SELECT count(*)::int FROM registry_versions v WHERE v.skill_id = s.id) AS versions
         FROM registry_skills s WHERE s.name IN ('kaiju-guide', 'charts') ORDER BY s.name`,
    );
    expect(rows.rows).toEqual([
      { name: "charts", publisher: "kaiju", versions: 1 },
      { name: "kaiju-guide", publisher: "maintainer", versions: 0 },
    ]);
  });
});
