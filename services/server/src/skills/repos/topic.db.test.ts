import * as db from "@kaiju/db";
import { SKILL_REPO_DIRECTIONS, type TopicRepoChanges } from "@kaiju/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { catalogSeed } from "../../testing/catalog-seed.js";
import {
  SKILLS_ORIGIN,
  SkillsRepoFixture,
  skillFiles,
  under,
  type Files,
} from "../../testing/skills-repo.js";

/** KOBE-1191: a topic tag whose repository alone decides which skills have it. */
const f = new SkillsRepoFixture();
const ids: Record<string, string> = {};
const TAGS = "/v1/site/skills";

const repoFiles = (skills: Record<string, string>): Files =>
  Object.assign(
    {},
    ...Object.entries(skills).map(([name, semver]) => under(name, skillFiles(name, semver))),
  ) as Files;

const tagsOf = async (name: string) =>
  (
    await f.h.admin.query<{ name: string }>(
      `SELECT t.name FROM registry_skill_tags st JOIN registry_tags t ON t.id = st.tag_id
        WHERE st.skill_id = $1 ORDER BY t.name`,
      [ids[name]],
    )
  ).rows.map((r) => r.name);
const setTags = (name: string, topic: string[]) =>
  f.admin.put(`${TAGS}/catalog/${ids[name]}/tags`, { system: [], topic });
const changes = async (tag: string) =>
  (await f.admin.get(`/v1/site/skill-repos/${(await f.topicRepo(tag)).id}/tag-changes`))
    .json as unknown as TopicRepoChanges;
const names = (list: readonly { name: string }[]) => list.map((s) => s.name);
const catalogRow = async (name: string) =>
  (
    (await f.admin.get(`${TAGS}/catalog`)).json.skills as {
      name: string;
      latest: string | null;
      repo: { tag: string; gone: boolean } | null;
    }[]
  ).find((s) => s.name === name);

beforeAll(async () => {
  await f.open();
  const submitter = await f.h.createUser("maker@repos.test");
  const reviewer = await f.h.createUser("reviewer@repos.test");
  const seed = catalogSeed(() => f.h.admin);
  for (const name of ["ours", "theirs", "other", "untouched"])
    ids[name] = (await seed.catalogSkill(name, submitter, reviewer, [["1.0.0", "approved"]])).skill;
  for (const name of ["finance", "plain"]) await f.admin.post(`${TAGS}/tags`, { name });
  for (const name of ["ours", "theirs"]) await setTags(name, ["finance", "plain"]);
  f.git.repo("finance");
  f.push("finance", repoFiles({ ours: "1.1.0", fresh: "1.0.0", other: "1.0.0" }));
});
afterAll(() => f.close());

describe("a topic tag's repository (KOBE-1191)", () => {
  it("keeps the protocol's and the database's directions equal", () => {
    expect(db.SKILL_REPO_DIRECTIONS).toEqual(SKILL_REPO_DIRECTIONS);
  });

  it("is added by a Site admin, one per active topic tag, and decides nothing yet", async () => {
    const repo = await f.addTopicRepo("finance", "finance");
    expect(repo).toMatchObject({ kind: "topic", direction: "get", active: false, error: null });
    expect(Object.fromEntries(repo.skills.map((s) => [s.name, s.state]))).toEqual({
      ours: "newer",
      fresh: "new",
      other: "conflicting",
    });
    const body = {
      tagId: repo.tag?.id,
      direction: "get",
      url: `${SKILLS_ORIGIN}/finance.git`,
    };
    expect((await f.member.post("/v1/site/skill-repos", body)).status).toBe(403);
    const again = await f.admin.post("/v1/site/skill-repos", body);
    expect([again.status, again.json.code]).toEqual([409, "has_repo"]);
    const system = await f.h.admin.query(`SELECT id FROM registry_tags WHERE name = 'default'`);
    const onDefault = { ...body, tagId: system.rows[0].id };
    expect((await f.admin.post("/v1/site/skill-repos", onDefault)).status).toBe(404);
    // Still by hand.
    expect((await setTags("theirs", ["plain"])).status).toBe(200);
    expect((await setTags("theirs", ["finance", "plain"])).status).toBe(200);
    expect(JSON.stringify(await f.audits("skill.repo.added"))).not.toContain("secret-token");
  });

  it("lists who loses the tag and refuses a confirmation of anything else (ac-2)", async () => {
    const seen = await changes("finance");
    expect([names(seen.keep), names(seen.gain), names(seen.lose)]).toEqual([
      ["ours"],
      [],
      ["theirs"],
    ]);
    const at = `/v1/site/skill-repos/${(await f.topicRepo("finance")).id}/activate`;
    for (const body of [
      { commit: seen.commit, lose: [] },
      { commit: "0".repeat(40), lose: [ids.theirs] },
      { commit: seen.commit, lose: [ids.ours] },
    ]) {
      const res = await f.admin.post(at, body);
      expect([res.status, res.json.code]).toEqual([409, "changed"]);
    }
    expect((await f.member.post(at, { commit: seen.commit, lose: [ids.theirs] })).status).toBe(403);
    expect(await tagsOf("theirs")).toEqual(["finance", "plain"]);
  });

  it("once confirmed decides the tag; the skills that lost it stay in the Catalog (ac-2)", async () => {
    const repo = await f.activate("finance");
    expect(repo.active).toBe(true);
    expect(await tagsOf("ours")).toEqual(["finance", "plain"]);
    expect(await tagsOf("theirs")).toEqual(["plain"]);
    expect(await catalogRow("theirs")).toMatchObject({ latest: "1.0.0", repo: null });
    expect(await catalogRow("ours")).toMatchObject({ repo: { tag: "finance", gone: false } });
    expect(await f.audits("skill.repo.activated")).toMatchObject([{ kept: 1, lost: 1 }]);
    expect((await f.audits("skill.catalog.tags_changed")).at(-1)).toMatchObject({
      name: "theirs",
      topicRemoved: ["finance"],
      repoId: repo.id,
    });
  });

  it("nobody adds or removes the tag by hand now, or retires it (ac-1)", async () => {
    for (const [name, topic] of [
      ["ours", ["plain"]],
      ["untouched", ["finance"]],
    ] as const) {
      const res = await setTags(name, [...topic]);
      expect([res.status, res.json.code]).toEqual([409, "from_repo"]);
      expect(res.json.message).toContain("finance");
    }
    const { tag } = await f.topicRepo("finance");
    const retired = await f.admin.patch(`${TAGS}/tags/${tag?.id}`, { status: "retired" });
    expect([retired.status, retired.json.code]).toEqual([409, "has_repo"]);
    const { tags } = (await f.admin.get(`${TAGS}/tags`)).json as {
      tags: { name: string; repo: { decides: boolean } | null }[];
    };
    expect(tags.find((t) => t.name === "finance")?.repo).toMatchObject({ decides: true });
    // Other tags of the same skills, and tags without a repository, work as before (ac-5).
    expect((await setTags("ours", ["finance"])).status).toBe(200);
    expect((await setTags("untouched", ["plain"])).status).toBe(200);
    expect(tags.find((t) => t.name === "plain")?.repo).toBeNull();
  });

  it("a skill gone from the repository loses the tag and keeps working (ac-4)", async () => {
    f.push("finance", repoFiles({ fresh: "1.0.0" }));
    let repo = await f.checkTopic("finance");
    expect(repo.skills.find((s) => s.name === "ours")?.state).toBe("gone");
    expect(await tagsOf("ours")).toEqual([]);
    expect(await catalogRow("ours")).toMatchObject({
      latest: "1.0.0",
      repo: { tag: "finance", gone: true },
    });
    // Back in the repository: back on the tag.
    f.push("finance", repoFiles({ fresh: "1.0.0", ours: "1.1.0" }));
    repo = await f.checkTopic("finance");
    expect(repo.skills.find((s) => s.name === "ours")?.state).toBe("newer");
    expect(await tagsOf("ours")).toEqual(["finance"]);
  });

  it("a check that can't read the repository changes no tag", async () => {
    await f.h.admin.query(`UPDATE skill_repos SET branch = 'nope' WHERE kind = 'topic'`);
    expect((await f.checkTopic("finance")).error?.code).toBe("branch_not_found");
    expect(await tagsOf("ours")).toEqual(["finance"]);
    await f.h.admin.query(`UPDATE skill_repos SET branch = 'main' WHERE kind = 'topic'`);
    await f.checkTopic("finance");
  });

  it("another address decides nothing until it is confirmed too (ac-2)", async () => {
    f.git.repo("moved");
    f.push("moved", repoFiles({ fresh: "1.0.0" }));
    const { id } = await f.topicRepo("finance");
    const url = `${SKILLS_ORIGIN}/moved.git`;
    const res = await f.admin.patch(`/v1/site/skill-repos/${id}`, {
      url,
      token: "ghp_reader-secret-token-42",
    });
    expect(res.json.repo).toMatchObject({ active: false, commit: null });
    const early = await f.admin.post(`/v1/site/skill-repos/${id}/activate`, {
      commit: "0".repeat(40),
      lose: [],
    });
    expect([early.status, early.json.code]).toEqual([409, "not_read"]);
    await f.checker.sweep();
    expect(await tagsOf("ours")).toEqual(["finance"]);
    expect(names((await changes("finance")).lose)).toEqual(["ours"]);
    await f.activate("finance");
    expect(await tagsOf("ours")).toEqual([]);
  });

  it("taking the address off keeps the tag and allows changes by hand again (ac-3)", async () => {
    f.push("moved", repoFiles({ fresh: "1.0.0", ours: "1.1.0" }));
    await f.checkTopic("finance");
    expect(await tagsOf("ours")).toEqual(["finance"]);
    const { id } = await f.topicRepo("finance");
    expect((await f.member.delete(`/v1/site/skill-repos/${id}`)).status).toBe(403);
    expect((await f.admin.delete(`/v1/site/skill-repos/${id}`)).status).toBe(204);
    expect(await tagsOf("ours")).toEqual(["finance"]);
    expect((await setTags("ours", ["plain"])).status).toBe(200);
    expect((await setTags("ours", ["finance"])).status).toBe(200);
    expect((await f.admin.delete(`/v1/site/skill-repos/${id}`)).status).toBe(404);
    // The Site Skills Repo is built in.
    const site = (await f.site()).id;
    expect((await f.admin.delete(`/v1/site/skill-repos/${site}`)).status).toBe(409);
  });
});
