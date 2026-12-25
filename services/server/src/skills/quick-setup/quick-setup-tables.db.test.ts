import { randomUUID } from "node:crypto";
import { strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, TEAM_TABLES, USER_TABLES, type KaijuDatabase } from "@kaiju/db";
import { runWithAuditContext } from "../../audit/context.js";
import { RawBody, type TestBrowser } from "../../testing/browser.js";
import { openHarness, type Harness } from "../../testing/harness.js";
import { MemoryObjects } from "../../testing/memory-objects.js";
import { PostgresSkillStore } from "../skill-store.js";
import { applyBatch } from "./apply.js";
import { teamTiles } from "./columns.js";
import { previewBatch, type QuickSetupDeps } from "./evaluate.js";
import type { Change } from "./types.js";

/**
 * The QuickSetup tenancy exception's table guard (KOBE-993; CLAUDE.md, extended by Chris
 * 2026-12-12), followed into every helper: QuickSetup's reads, previews and every kind of Save run
 * on a connection pool that logs each statement sent, raw SQL and Drizzle alike, and every team or
 * user table those statements name must be on the allowed list. A helper that later reads or
 * writes another Workspace table (conversations, files, memory...) fails this test.
 */
const ALLOWED = new Set<string>([
  // Skill metadata and installs, their versions and approvals (the approved wording).
  "team_skills",
  "team_skill_versions",
  "team_skill_reviews",
  "team_skill_installs",
  // Extended by Chris 2026-12-12: install answers and skill install state.
  "team_members",
  "member_skill_enablements",
  "team_skill_requests",
  "team_skill_optouts",
  "team_skill_blocks",
  // Every change is audited per Workspace (the exception requires it).
  "audit_log",
]);

/** `team_members` only for user ids and roles (read-only). */
const TEAM_MEMBER_COLUMNS = /^(?:user_id|role|team_id)$/;

const objects = new MemoryObjects();
const blobStore = { objects, prefix: "kaiju/" };
let h: Harness;
let logged: KaijuDatabase;
const statements: string[] = [];
const foreign = randomUUID();
const own = randomUUID();
const ids = { site: "", builder: "", member: "" };
const as = {} as Record<keyof typeof ids, TestBrowser>;

const zip = (name: string) =>
  new RawBody(
    zipSync({
      "SKILL.md": strToU8(`---\nname: ${name}\ndescription: Skill ${name}.\n---\n# ${name}\n`),
    }),
    "application/zip",
  );
async function upload(who: keyof typeof ids, scope: string, name: string): Promise<string> {
  const r = await as[who].post(`/v1/skills?scope=${scope}`, zip(name));
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  return r.json.skill.id as string;
}

/** The team and user tables a statement names (after FROM, JOIN, INTO, UPDATE, TABLE). */
function tablesIn(text: string): string[] {
  return [...TEAM_TABLES, ...USER_TABLES].filter((t) =>
    new RegExp(
      `\\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\\s+(?:"?public"?\\.)?"?${t}"?(?![\\w])`,
      "i",
    ).test(text),
  );
}

beforeAll(async () => {
  h = await openHarness({ blobs: blobStore });
  ids.site = await h.createUser("site@qst.test", "admin");
  ids.builder = await h.createUser("builder@qst.test");
  ids.member = await h.createUser("member@qst.test");
  await h.admin.query(
    `INSERT INTO teams (id, slug, name) VALUES ($1, 'qst-own', 'Own'), ($2, 'qst-foreign', 'Foreign')`,
    [own, foreign],
  );
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $3, 'team_admin'),
       ($2, $4, 'contributor'), ($2, $5, 'member')`,
    [own, foreign, ids.site, ids.builder, ids.member],
  );
  for (const who of Object.keys(ids) as (keyof typeof ids)[]) {
    as[who] = await h.signIn(`${who}@qst.test`);
    const team = who === "site" ? own : foreign;
    expect((await as[who].put("/v1/me/teams/active", { teamId: team })).status).toBe(200);
    as[who].team = team;
  }
  expect((await as.site.put("/v1/site/settings", { skillsSetupMode: true })).status).toBe(200);
  logged = createDb(h.appUrl, { max: 2 });
  logged.pool.on("connect", (client) => {
    const query = client.query.bind(client) as (...args: unknown[]) => unknown;
    (client as unknown as { query: (...args: unknown[]) => unknown }).query = (...args) => {
      const first = args[0];
      const text =
        typeof first === "string" ? first : (first as { text?: string } | undefined)?.text;
      if (text) statements.push(text);
      return query(...args);
    };
  });
}, 120_000);
afterAll(async () => {
  await logged.close();
  await h.close();
});

describe("QuickSetup touches only the allowed Workspace tables (KOBE-993)", () => {
  it("reads, previews and every kind of Save, helpers included", async () => {
    const teamSkill = await upload("builder", "team", "tables-team");
    const toPublish = await upload("builder", "team", "tables-team-catalog");
    const mine = await upload("site", "personal", "tables-mine");
    const toMove = await upload("site", "personal", "tables-catalog");
    const deps: QuickSetupDeps = {
      db: logged.db,
      blobs: blobStore,
      store: new PostgresSkillStore(logged.db, blobStore),
    };
    const actor = { userId: ids.site, siteRole: "admin" as const };
    const run = <T>(fn: () => Promise<T>) =>
      runWithAuditContext({ actor: { kind: "user", id: ids.site }, ip: null, userAgent: null }, fn);
    statements.length = 0;

    const changes: Change[] = [
      { id: "1", op: "add", ref: { kind: "personal", skillId: mine }, to: "team" },
      { id: "2", op: "add", ref: { kind: "personal", skillId: toMove }, to: "catalog" },
      { id: "3", op: "move", ref: { kind: "team_skill", skillId: teamSkill }, to: "mine" },
    ];
    await run(() => teamTiles(logged.db, foreign));
    await run(() => previewBatch(deps, actor, foreign, changes));
    const first = await run(() => applyBatch(deps, actor, { teamId: foreign, changes }));
    expect(first.map((r) => r.code)).toEqual(["copied", "published", "copied"]);
    const catalog = await h.admin.query<{ id: string }>(
      `SELECT id FROM registry_skills WHERE name = 'tables-catalog'`,
    );
    const catalogId = catalog.rows[0]?.id as string;
    const second = await run(() =>
      applyBatch(deps, actor, {
        teamId: foreign,
        changes: [
          { id: "4", op: "add", ref: { kind: "catalog", skillId: catalogId }, to: "team" },
          { id: "5", op: "add", ref: { kind: "catalog", skillId: catalogId }, to: "mine" },
        ],
      }),
    );
    expect(second.map((r) => r.code)).toEqual(["installed", "copied"]);
    const third = await run(() =>
      applyBatch(deps, actor, {
        teamId: foreign,
        changes: [
          { id: "6", op: "remove", ref: { kind: "team_install", skillId: catalogId } },
          { id: "7", op: "remove", ref: { kind: "catalog", skillId: catalogId } },
        ],
      }),
    );
    expect(third.map((r) => r.code)).toEqual(["removed", "deprecated"]);
    // A Workspace skill published to the Catalog: the Catalog insert runs inside the visit.
    const fourth = await run(() =>
      applyBatch(deps, actor, {
        teamId: foreign,
        changes: [
          { id: "8", op: "add", ref: { kind: "team_skill", skillId: toPublish }, to: "catalog" },
        ],
      }),
    );
    expect(fourth.map((r) => r.code)).toEqual(["published"]);

    expect(statements.length).toBeGreaterThan(20);
    const touched = new Set(statements.flatMap(tablesIn));
    // The log saw the work (so an empty log can't pass), and nothing else.
    expect(touched.has("team_skill_installs")).toBe(true);
    expect(touched.has("team_members")).toBe(true);
    expect([...touched].filter((t) => !ALLOWED.has(t)).sort()).toEqual([]);
    // team_members: read only, user ids and roles only (no other of its columns is selected).
    const columns = await h.admin.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'team_members'`,
    );
    const others = columns.rows
      .map((r) => r.column_name)
      .filter((c) => !TEAM_MEMBER_COLUMNS.test(c));
    expect(others.length).toBeGreaterThan(0);
    for (const text of statements.filter((s) => tablesIn(s).includes("team_members"))) {
      expect(text, text).not.toMatch(/\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?team_members/i);
      // The SELECT list right before `FROM team_members` (the innermost select).
      const selected =
        /SELECT\s+((?:(?!SELECT)[\s\S])*?)\s+FROM\s+"?team_members"?/i.exec(text)?.[1] ?? "";
      for (const c of others) expect(selected, text).not.toMatch(new RegExp(`\\b${c}\\b`));
      expect(selected, text).not.toMatch(/\*/);
    }
  });

  it("recognises table names in raw and Drizzle SQL", () => {
    expect(tablesIn('select "id" from "threads" where 1')).toEqual(["threads"]);
    expect(tablesIn("INSERT INTO team_skill_installs (team_id) VALUES ($1)")).toEqual([
      "team_skill_installs",
    ]);
    expect(tablesIn("SELECT 1 FROM x FOR UPDATE OF s")).toEqual([]);
  });
});
