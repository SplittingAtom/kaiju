import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { sql, withTeam } from "@kaiju/db";
import { EventStreamFixture, type Person } from "../testing/event-stream-fixture.js";

/**
 * KOBE-957 (MWB-2): the Memory Workbench preview routes against a real database. ac-1: who may
 * preview at each level (My memory: any member, own view; Workspace console: Team admins and
 * Workspace stewards; Site console: Site admins and Site stewards, only Workspaces they are a
 * member of, or Site layers only); ac-2: start from a message only with the viewer's own message;
 * zod input; the per-member rate limit through the routes.
 */
const fx = new EventStreamFixture();
let admin: Person;
let member: Person;
let steward: Person;
let siteAdmin: Person;
let siteSteward: Person;
let team: string;
let otherTeam: string;
const WORD = `wombat${randomBytes(3).toString("hex")}`;
const ITEMS = "/v1/memory/semantic/items";
const ME = "/v1/memory/workbench/preview";
const TEAM = "/v1/team/memory/workbench/preview";
const SITE = "/v1/site/memory/workbench/preview";
const ids: Record<string, string> = {};

beforeAll(async () => {
  await fx.setup([{}]);
  const tag = () => randomBytes(2).toString("hex");
  admin = await fx.person(`adm${tag()}`);
  member = await fx.person(`mem${tag()}`);
  steward = await fx.person(`stw${tag()}`);
  siteAdmin = await fx.person(`sad${tag()}`);
  siteSteward = await fx.person(`sst${tag()}`);
  team = await fx.team(`mwr-${tag()}`, admin, [member, steward, siteAdmin, siteSteward]);
  // A second Workspace none of the Site curators belongs to (MW-16).
  const stranger = await fx.person(`str${tag()}`);
  otherTeam = await fx.team(`mwo-${tag()}`, stranger);
  await fx.admin.query(
    `INSERT INTO memory_stewards (team_id, user_id, granted_by) VALUES ($1, $2, $3)`,
    [team, steward.id, admin.id],
  );
  await fx.admin.query(`INSERT INTO site_roles (user_id, role) VALUES ($1, 'admin')`, [
    siteAdmin.id,
  ]);
  await fx.admin.query(
    `INSERT INTO site_grants (user_id, "grant", granted_by) VALUES ($1, 'memory_steward', $2)`,
    [siteSteward.id, siteAdmin.id],
  );
  ids.team = await save(admin, "team", `Workspace fact ${WORD}`);
  ids.site = await save(siteAdmin, "site", `Site fact ${WORD}`);
  ids.mine = await save(member, "user", `My private ${WORD}`);
});

afterAll(() => fx.teardown());
afterEach(() => fx.admin.query(`DELETE FROM kobe_rate_limits WHERE key LIKE '%memory-preview:%'`));

async function save(p: Person, scope: string, statement: string): Promise<string> {
  const res = await p.browser.post(ITEMS, { scope, kind: "fact", statement });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return (res.json as { id: string }).id;
}

const prompt = `What about the ${WORD}?`;

interface Answer {
  viewpoint: string;
  candidates: { item: { id: string }; layer: string }[];
  picked: { item: { id: string } }[];
  query: { source: string };
  hidden: unknown;
}
const picked = (json: unknown) => (json as Answer).picked.map((p) => p.item.id);

/** A message run of `who` whose input is `message`. */
async function messageRun(who: Person, message: string): Promise<string> {
  const runId = await fx.run(team, who);
  await withTeam(fx.db, team, (tx) =>
    tx.execute(sql`UPDATE runs SET input = ${message} WHERE team_id = ${team} AND id = ${runId}`),
  );
  return runId;
}

describe("My memory: any member, their own view (ac-1)", () => {
  it("a member previews their own full view, personal memories included", async () => {
    const res = await member.browser.post(ME, { prompt });
    expect(res.status, res.text).toBe(200);
    expect((res.json as Answer).viewpoint).toBe("self");
    expect(picked(res.json)).toEqual(expect.arrayContaining([ids.mine, ids.team, ids.site]));
  });

  it("refuses a shared view, console-only fields and invalid input", async () => {
    for (const body of [
      { prompt, viewpoint: { kind: "all_members" } },
      { prompt, site_layers_only: true },
      { prompt, workspace_id: team },
      { prompt: " " },
      { prompt, budget_kib: 17 },
      { prompt, extra: 1 },
      { prompt, viewpoint: { kind: "member" } },
    ]) {
      const res = await member.browser.post(ME, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });
});

describe("Workspace console: Team admins and Workspace stewards (ac-1)", () => {
  it("a plain member cannot use the Workspace or the Site preview", async () => {
    expect((await member.browser.post(TEAM, { prompt })).status).toBe(403);
    expect((await member.browser.post(SITE, { prompt })).status).toBe(403);
    expect((await member.browser.post(SITE, { prompt, site_layers_only: true })).status).toBe(403);
  });

  it("an admin and a steward see shared layers: all members or one member, never personal", async () => {
    for (const who of [admin, steward]) {
      for (const viewpoint of [undefined, { kind: "member", user_id: member.id }]) {
        const res = await who.browser.post(TEAM, { prompt, ...(viewpoint ? { viewpoint } : {}) });
        expect(res.status, res.text).toBe(200);
        const a = res.json as Answer;
        expect(a.viewpoint).toBe(viewpoint ? "member" : "all_members");
        expect(picked(a)).toEqual(expect.arrayContaining([ids.team, ids.site]));
        expect(res.text).not.toContain(ids.mine);
        expect(res.text).not.toContain("My private");
        // Only the member has a personal memory: counted, never read.
        expect(a.hidden).toMatchObject({ personalMemories: 1 });
      }
      expect((await who.browser.post(TEAM, { prompt, viewpoint: { kind: "self" } })).status).toBe(
        400,
      );
    }
  });

  it("a Site admin who is a plain member is no Workspace curator here", async () => {
    expect((await siteAdmin.browser.post(TEAM, { prompt })).status).toBe(403);
  });
});

describe("Site console: Site admins and Site stewards (ac-1, MW-15, MW-16)", () => {
  it("previews a Workspace they are a member of, by default the active one", async () => {
    for (const who of [siteAdmin, siteSteward]) {
      for (const body of [{ prompt }, { prompt, workspace_id: team }]) {
        const res = await who.browser.post(SITE, body);
        expect(res.status, res.text).toBe(200);
        expect((res.json as Answer).viewpoint).toBe("all_members");
        expect(picked(res.json)).toEqual(expect.arrayContaining([ids.team, ids.site]));
        expect(res.text).not.toContain(ids.mine);
      }
    }
  });

  it("cannot pick a Workspace they are not in", async () => {
    for (const who of [siteAdmin, siteSteward]) {
      const res = await who.browser.post(SITE, { prompt, workspace_id: otherTeam });
      expect(res.status, res.text).toBe(403);
      expect((res.json as { code: string }).code).toBe("not_a_member");
    }
  });

  it("refuses a Workspace that is not active, even one they are a member of (KOBE-1095)", async () => {
    const closing = await fx.team(`mwd-${randomBytes(2).toString("hex")}`, admin, [
      siteAdmin,
      siteSteward,
    ]);
    // `fx.team` made it their active Workspace; the other tests use `team`.
    for (const p of [admin, siteAdmin, siteSteward]) await fx.activate(p, team);
    for (const state of ["pending_deletion", "deleting"] as const) {
      // Past the deletion guard trigger: only the state matters here.
      await fx.admin.query(`SET session_replication_role = replica`);
      try {
        await fx.admin.query(`UPDATE teams SET state = $2 WHERE id = $1`, [closing, state]);
      } finally {
        await fx.admin.query(`SET session_replication_role = origin`);
      }
      for (const who of [siteAdmin, siteSteward]) {
        const res = await who.browser.post(SITE, { prompt, workspace_id: closing });
        expect(res.status, res.text).toBe(409);
        expect(res.json).toMatchObject({ code: "workspace_pending_deletion", state });
      }
    }
    // A non-member still learns nothing about the Workspace's state.
    const res = await siteAdmin.browser.post(SITE, { prompt, workspace_id: otherTeam });
    expect((res.json as { code: string }).code).toBe("not_a_member");
  });

  it("Site layers only: Policy and Site memories, no Workspace", async () => {
    const res = await siteSteward.browser.post(SITE, { prompt, site_layers_only: true });
    expect(res.status, res.text).toBe(200);
    const a = res.json as Answer;
    expect(a.viewpoint).toBe("site_layers");
    expect(picked(a)).toContain(ids.site);
    expect(a.candidates.every((c) => c.layer === "site" || c.layer === "policy")).toBe(true);
    expect(res.text).not.toContain(ids.team);
    const extra = await siteSteward.browser.post(SITE, {
      prompt,
      site_layers_only: true,
      workspace_id: team,
    });
    expect(extra.status).toBe(400);
    expect(
      (await siteAdmin.browser.post(SITE, { prompt, viewpoint: { kind: "self" } })).status,
    ).toBe(400);
  });
});

describe("start from a message: only the viewer's own (ac-2)", () => {
  it("the viewer's own message starts the preview; anyone else's is not found, at every level", async () => {
    const mine = await messageRun(member, `Tell me about ${WORD}`);
    const own = await member.browser.post(ME, { prompt, source_run_id: mine });
    expect(own.status, own.text).toBe(200);
    expect((own.json as Answer).query.source).toBe("message");
    const theirs = await messageRun(admin, `Admin asks about ${WORD}`);
    const refused = await member.browser.post(ME, { prompt, source_run_id: theirs });
    expect(refused.status).toBe(404);
    expect((refused.json as { code: string }).code).toBe("message_not_found");
    // An admin cannot start from a member's message either, in any view.
    for (const [who, path] of [
      [admin, TEAM],
      [siteAdmin, SITE],
    ] as const) {
      const res = await who.browser.post(path, { prompt, source_run_id: mine });
      expect(res.status, res.text).toBe(404);
    }
  });
});

describe("rate limit (MW-D2)", () => {
  it("the 21st preview in a minute is refused with 429 and Retry-After, across levels", async () => {
    for (let i = 0; i < 10; i++)
      expect((await admin.browser.post(ME, { prompt })).status).toBe(200);
    for (let i = 0; i < 10; i++)
      expect((await admin.browser.post(TEAM, { prompt })).status).toBe(200);
    const res = await admin.browser.post(TEAM, { prompt });
    expect(res.status).toBe(429);
    expect(res.json).toEqual({
      code: "rate_limited",
      message: "Too many memory previews. Wait a minute and try again.",
    });
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await member.browser.post(ME, { prompt })).status).toBe(200);
  });
});
