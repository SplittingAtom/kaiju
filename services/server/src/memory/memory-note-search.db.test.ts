import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { memorySearchResponseSchema } from "@kaiju/protocol";
import { EventStreamFixture, type Person } from "../testing/event-stream-fixture.js";
import { MemoryObjects } from "../testing/memory-objects.js";
import { SEARCH_RATE_LIMIT } from "../workspace-files/search-limit.js";

/**
 * KOBE-1059 (MN-9): `GET /v1/memory/search`, the command palette's note path search: own personal
 * notes and readable projects' notes only (another member's never), paths and project names, no
 * content; switches; the rate limit shared with the file search.
 */
const fx = new EventStreamFixture();
const blobs = { objects: new MemoryObjects(), prefix: "kaiju/" };

beforeAll(async () => {
  await fx.setup([{}], () => ({ blobs }));
});
afterAll(() => fx.teardown());

let n = 0;
async function world() {
  const admin = await fx.person(`nsa${n++}`);
  const member = await fx.person(`nsm${n}`);
  const other = await fx.person(`nso${n}`);
  const team = await fx.team(`t-nsearch-${n}`, admin, [member, other]);
  return { admin, member, other, team };
}

async function project(team: string, admin: Person, name: string, archived = false) {
  const id = randomUUID();
  await fx.admin.query(
    `INSERT INTO projects (team_id, id, slug, name, created_by, archived_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [team, id, `p-${id.slice(0, 8)}`, name, admin.id, archived ? new Date() : null],
  );
  return id;
}

const putUser = (p: Person, path: string, content = "secret body") =>
  p.browser.put("/v1/memory", { scope: "user", path, content });
const putProject = (p: Person, projectId: string, path: string) =>
  p.browser.put(`/v1/memory?project_id=${projectId}`, {
    scope: "project",
    path,
    content: "project body",
  });
const search = (p: Person, q: string, extra = "") =>
  p.browser.get(`/v1/memory/search?q=${encodeURIComponent(q)}${extra}`);
const hits = async (p: Person, q: string) => {
  const res = await search(p, q);
  expect(res.status, res.text).toBe(200);
  return memorySearchResponseSchema.parse(res.json).notes;
};

describe("note path search", () => {
  it("finds own notes and project notes, never another member's, without content", async () => {
    const w = await world();
    const pid = await project(w.team, w.admin, "Apollo");
    const gone = await project(w.team, w.admin, "Old", true);
    expect((await putUser(w.member, "topics/deploy.md")).status).toBe(200);
    expect((await putUser(w.other, "topics/deploy-secrets.md")).status).toBe(200);
    expect((await putProject(w.admin, pid, "runbooks/deploy-steps.md")).status).toBe(200);
    // An archived project's notes are not offered (the palette is for jumping).
    await fx.admin.query(`UPDATE projects SET archived_at = NULL WHERE id = $1`, [gone]);
    expect((await putProject(w.admin, gone, "deploy-old.md")).status).toBe(200);
    await fx.admin.query(`UPDATE projects SET archived_at = now() WHERE id = $1`, [gone]);

    const found = await hits(w.member, "DEPLOY");
    // Both names start with the query: newest first.
    expect(found.map((h) => [h.scope, h.path, h.title])).toEqual([
      ["project", "runbooks/deploy-steps.md", "Apollo"],
      ["user", "topics/deploy.md", null],
    ]);
    expect(found).toHaveLength(2);
    expect(JSON.stringify(found)).not.toContain("body");
    expect(Object.keys(found[0] ?? {}).sort()).toEqual(["id", "path", "scope", "title"]);
    // The other member sees their own note and the project's, never the member's.
    const theirs = await hits(w.other, "deploy");
    expect(theirs.map((h) => h.path).sort()).toEqual([
      "runbooks/deploy-steps.md",
      "topics/deploy-secrets.md",
    ]);
    // A team admin does not see members' personal notes either.
    expect((await hits(w.admin, "topics")).map((h) => h.path)).toEqual([]);
  });

  it("stays in the active Workspace", async () => {
    const w = await world();
    const elsewhere = await world();
    const pid = await project(elsewhere.team, elsewhere.admin, "Far");
    await putProject(elsewhere.admin, pid, "far-away.md");
    await putUser(elsewhere.member, "far-mine.md");
    expect(await hits(w.member, "far")).toEqual([]);
    expect(await hits(w.admin, "far")).toEqual([]);
  });

  it("ranks names starting with the query first and caps at limit", async () => {
    const w = await world();
    await putUser(w.member, "a/plan-old.md");
    await putUser(w.member, "my-plan.md");
    await putUser(w.member, "plan.md");
    const found = await hits(w.member, "plan");
    expect(found.map((h) => h.path)).toEqual(["plan.md", "a/plan-old.md", "my-plan.md"]);
    const one = memorySearchResponseSchema.parse((await search(w.member, "plan", "&limit=1")).json);
    expect(one.notes.map((h) => h.path)).toEqual(["plan.md"]);
  });

  it("checks the query", async () => {
    const w = await world();
    for (const bad of [
      "",
      "?q=",
      `?q=${"x".repeat(101)}`,
      "?q=a%00b",
      "?q=ab&limit=0",
      "?q=ab&limit=21",
      "?q=ab&scope=user",
    ]) {
      const res = await w.member.browser.get(`/v1/memory/search${bad}`);
      expect(res.status, bad).toBe(400);
    }
    // Wildcards are plain characters.
    await putUser(w.member, "notes.md");
    expect(await hits(w.member, "%")).toEqual([]);
    expect(await hits(w.member, "_")).toEqual([]);
  });

  it("leaves out a scope whose switches are off; both off is memory_disabled", async () => {
    const w = await world();
    const pid = await project(w.team, w.admin, "Beta");
    await putUser(w.member, "beta-mine.md");
    await putProject(w.admin, pid, "beta-project.md");
    const team = (body: object) => w.admin.browser.put("/v1/memory/settings?level=team", body);
    expect((await team({ project_memory_enabled: false })).status).toBe(200);
    expect((await hits(w.member, "beta")).map((h) => h.path)).toEqual(["beta-mine.md"]);
    expect((await team({ memory_enabled: false })).status).toBe(200);
    const off = await search(w.member, "beta");
    expect(off.status).toBe(403);
    expect(off.json).toMatchObject({ code: "memory_disabled" });
  });

  it("shares the file search's rate limit", async () => {
    const w = await world();
    await fx.admin.query(
      `INSERT INTO kobe_rate_limits (key, count, window_start, expires_at) VALUES ($1, $2, $3, $3::bigint + 3600000)
       ON CONFLICT (key) DO UPDATE SET count = EXCLUDED.count, window_start = EXCLUDED.window_start, expires_at = EXCLUDED.expires_at`,
      [`kobe:workspace-search:${w.member.id}`, SEARCH_RATE_LIMIT.max, Date.now()],
    );
    const res = await search(w.member, "anything");
    expect(res.status).toBe(429);
    expect(res.json).toMatchObject({ code: "rate_limited" });
    expect((await search(w.other, "anything")).status).toBe(200);
  });
});
