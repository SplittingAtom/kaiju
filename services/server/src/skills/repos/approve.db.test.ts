import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SkillRepoEntryView } from "@kaiju/protocol";
import { SITE_QUEUES } from "../../admin-attention/site.js";
import { SkillsRepoFixture, skillFiles, under, type Files } from "../../testing/skills-repo.js";

/** KOBE-1192: a topic repository's skills reach the Catalog only by a Site admin's approval. */
const f = new SkillsRepoFixture();
const TAG = "finance";
const repoFiles = (skills: Record<string, string>): Files =>
  Object.assign(
    {},
    ...Object.entries(skills).map(([name, semver]) => under(name, skillFiles(name, semver))),
  ) as Files;

const entry = async (name: string): Promise<SkillRepoEntryView> => {
  const found = (await f.topicRepo(TAG)).skills.find((s) => s.name === name);
  if (!found) throw new Error(`no entry ${name}`);
  return found;
};
/** Approve or reject as the page does: the package and commit it shows. */
async function decide(verb: "approve" | "reject", name: string, over: object = {}, as = f.admin) {
  const repo = await f.topicRepo(TAG);
  const e = await entry(name);
  return as.post(`/v1/site/skill-repos/${repo.id}/skills/${e.id}/${verb}`, {
    commit: repo.commit,
    packageHash: e.packageHash,
    ...over,
  });
}
const versions = async (name: string) =>
  (
    await f.h.admin.query(
      `SELECT v.semver, v.state, v.publisher, v.package_hash, v.source->'skillsRepo'->>'commit' AS commit,
              v.submitted_by = (SELECT id FROM users WHERE email = 'admin@repos.test') AS by_admin
         FROM registry_versions v JOIN registry_skills s ON s.id = v.skill_id
        WHERE s.name = $1 ORDER BY v.seq`,
      [name],
    )
  ).rows;
/** The console home's card, past its 15 s cache. */
const waiting = async () => {
  const queue = SITE_QUEUES.find((q) => q.kind === "skill_repo_approvals");
  const db = f.h.deps.database.db;
  return (await queue?.count({ db, now: new Date(), userId: "" }))?.count;
};

beforeAll(async () => {
  await f.open();
  f.git.repo("finance");
  f.push("finance", repoFiles({ ledger: "1.0.0", budget: "1.0.0" }));
  await f.addTopicRepo(TAG, "finance");
});
afterAll(() => f.close());

describe("approving a topic repository's skills (KOBE-1192)", () => {
  it("publishes nothing before the tag is confirmed and the skill approved (ac-1)", async () => {
    const early = await decide("approve", "ledger");
    expect([early.status, early.json.code]).toEqual([409, "not_active"]);
    expect(await waiting()).toBe(0);
    await f.activate(TAG);
    expect(await versions("ledger")).toEqual([]);
    // Update, the Site Skills Repo's way in, is not one for a topic repository.
    const repo = await f.topicRepo(TAG);
    const e = await entry("ledger");
    const update = await f.admin.post(`/v1/site/skill-repos/${repo.id}/update`, {
      skills: [{ id: e.id, packageHash: e.packageHash }],
    });
    expect([update.status, update.json.code]).toEqual([409, "needs_approval"]);
    expect((await decide("approve", "ledger", {}, f.member)).status).toBe(403);
    expect(await versions("ledger")).toEqual([]);
  });

  it("tells Site admins what waits (ac-6)", async () => {
    expect(await waiting()).toBe(2);
  });

  it("publishes exactly the package and commit shown, on the tag and installed nowhere (ac-2, ac-3)", async () => {
    for (const over of [{ commit: "0".repeat(40) }, { packageHash: "0".repeat(64) }]) {
      const res = await decide("approve", "ledger", over);
      expect([res.status, res.json.code]).toEqual([409, "changed"]);
    }
    const before = await entry("ledger");
    const repo = await f.topicRepo(TAG);
    const diff = await f.admin.get(`/v1/site/skill-repos/${repo.id}/skills/${before.id}/diff`);
    expect(diff.json).toMatchObject({ commit: repo.commit, against: null, findings: [] });
    const res = await decide("approve", "ledger");
    expect(res.status).toBe(200);
    expect(await versions("ledger")).toEqual([
      {
        semver: "1.0.0",
        state: "approved",
        publisher: "site",
        package_hash: before.packageHash,
        commit: repo.commit,
        by_admin: true,
      },
    ]);
    expect(await entry("ledger")).toMatchObject({ state: "unchanged", installedSemver: "1.0.0" });
    const { skills } = (await f.admin.get("/v1/site/skills/catalog")).json as {
      skills: { name: string; topic: string[]; system: string[]; repo: unknown }[];
    };
    expect(skills.find((s) => s.name === "ledger")).toMatchObject({
      topic: [TAG],
      system: [],
      repo: { tag: TAG, gone: false },
    });
    const installs = await f.h.admin.query(
      `SELECT 1 FROM team_skill_installs i JOIN registry_skills s ON s.id = i.skill_id WHERE s.name = 'ledger'`,
    );
    expect(installs.rows).toEqual([]);
    expect(await f.audits("skill.repo.skill_approved")).toMatchObject([
      { name: "ledger", semver: "1.0.0", commit: repo.commit, created: true },
    ]);
    expect((await decide("approve", "ledger")).json.code).toBe("changed");
    expect(await waiting()).toBe(1);
  });

  it("an update waits for its own approval, and a newer commit for a new look (ac-1, ac-2, ac-4)", async () => {
    f.push("finance", repoFiles({ ledger: "1.1.0", budget: "1.0.0" }));
    const shown = await f.checkTopic(TAG);
    expect(await entry("ledger")).toMatchObject({ state: "newer", installedSemver: "1.0.0" });
    expect((await versions("ledger")).map((v) => v.semver)).toEqual(["1.0.0"]);
    // Another commit, the same ledger: what was shown is no longer what is there.
    f.push("finance", repoFiles({ ledger: "1.1.0", budget: "1.0.1" }));
    await f.checkTopic(TAG);
    const stale = await decide("approve", "ledger", { commit: shown.commit });
    expect([stale.status, stale.json.code]).toEqual([409, "changed"]);
    expect((await decide("approve", "ledger")).status).toBe(200);
    expect((await versions("ledger")).map((v) => [v.semver, v.state])).toEqual([
      ["1.0.0", "approved"],
      ["1.1.0", "approved"],
    ]);
    // Not a Default skill: nothing is pushed to a Workspace, each install decides.
    expect((await f.admin.get("/v1/site/skills/default-syncs")).json.syncs).toEqual([]);
  });

  it("doesn't offer a rejected version again, a later one it does (ac-5)", async () => {
    expect((await decide("reject", "budget")).status).toBe(200);
    expect(await entry("budget")).toMatchObject({ state: "rejected", semver: "1.0.1" });
    expect(await waiting()).toBe(0);
    await f.checkTopic(TAG);
    expect((await entry("budget")).state).toBe("rejected");
    // Gone and back again, and a lower number: still rejected.
    f.push("finance", repoFiles({ ledger: "1.1.0" }));
    await f.checkTopic(TAG);
    f.push("finance", repoFiles({ ledger: "1.1.0", budget: "1.0.0" }));
    await f.checkTopic(TAG);
    expect((await entry("budget")).state).toBe("rejected");
    f.push("finance", repoFiles({ ledger: "1.1.0", budget: "1.1.0" }));
    await f.checkTopic(TAG);
    expect((await entry("budget")).state).toBe("new");
    expect(await waiting()).toBe(1);
    expect(await f.audits("skill.repo.skill_rejected")).toMatchObject([
      { name: "budget", semver: "1.0.1" },
    ]);
    // A rejection is not final: the same page can still approve the version.
    await decide("reject", "budget");
    expect((await decide("approve", "budget")).status).toBe(200);
  });

  it("refuses a retired skill, a blocklisted package and a name taken meanwhile", async () => {
    f.push("finance", repoFiles({ ledger: "1.2.0", budget: "1.1.0", late: "1.0.0" }));
    await f.checkTopic(TAG);
    await f.h.admin.query(`UPDATE registry_skills SET status = 'archived' WHERE name = 'ledger'`);
    expect((await decide("approve", "ledger")).json.code).toBe("retired");
    await f.h.admin.query(`UPDATE registry_skills SET status = 'active' WHERE name = 'ledger'`);
    await f.h.admin.query(`INSERT INTO registry_skills (name, summary) VALUES ('late', 'Mine.')`);
    expect((await decide("approve", "late")).json.code).toBe("name_taken");
    const { packageHash } = await entry("ledger");
    await f.h.admin.query(
      `INSERT INTO skill_blocklist (content_hash, reason, added_by)
       SELECT $1, 'bad', id FROM users WHERE email = 'admin@repos.test'`,
      [packageHash],
    );
    expect((await decide("approve", "ledger")).json.code).toBe("blocklisted");
    expect((await versions("ledger")).map((v) => v.semver)).toEqual(["1.0.0", "1.1.0"]);
  });
});
