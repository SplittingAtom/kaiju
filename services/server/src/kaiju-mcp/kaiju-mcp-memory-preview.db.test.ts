import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Person } from "../testing/event-stream-fixture.js";
import { KaijuMcpHarness, type KaijuWorld } from "../testing/kaiju-mcp-harness.js";

/**
 * The Memory Workbench preview tools end to end (KOBE-957 ac-3, spec MW-14): through the real MCP
 * proxy and internal listener on a real Postgres. `team_memory_preview` for Team admins and
 * Workspace stewards, `site_memory_preview` for Site admins and Site stewards (the conversation's
 * workspace or Site layers only); shared layers only, never a personal memory; the person's
 * preview limit (20 a minute) applies to tool calls; My memory's own view is never reachable
 * through a tool.
 */
const h = new KaijuMcpHarness();
const fx = h.fx;

beforeAll(() => h.setup());
afterAll(() => h.teardown());
beforeEach(() => h.reset());
afterEach(() => fx.admin.query(`DELETE FROM kobe_rate_limits WHERE key LIKE '%memory-preview:%'`));

const ITEMS = "/v1/memory/semantic/items";
const WORD = `numbat${randomUUID().slice(0, 6)}`;
const prompt = `What do we know about the ${WORD}?`;

interface PreviewWorld extends KaijuWorld {
  readonly steward: Person;
  readonly siteSteward: Person;
  readonly siteAdmin: Person;
  readonly teamItem: string;
  readonly siteItem: string;
  readonly personal: string;
}

async function save(p: Person, scope: string, statement: string): Promise<string> {
  // Each world saves the same words (Site items are Site-wide): save past the near-duplicate check.
  const res = await p.browser.post(ITEMS, {
    scope,
    kind: "fact",
    statement,
    overrides: { lint: true },
  });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return (res.json as { id: string }).id;
}

async function previewWorld(): Promise<PreviewWorld> {
  const w = await h.world("read");
  const steward = await fx.person(`ps${randomUUID().slice(0, 4)}`);
  const siteSteward = await fx.person(`pt${randomUUID().slice(0, 4)}`);
  const siteAdmin = await fx.person(`pa${randomUUID().slice(0, 4)}`);
  for (const p of [steward, siteSteward, siteAdmin]) {
    await fx.addMember(w.team, p);
    await fx.activate(p, w.team);
  }
  await fx.admin.query(
    `INSERT INTO memory_stewards (team_id, user_id, granted_by) VALUES ($1, $2, $3)`,
    [w.team, steward.id, w.admin.id],
  );
  await fx.admin.query(`INSERT INTO site_roles (user_id, role) VALUES ($1, 'admin')`, [
    siteAdmin.id,
  ]);
  await fx.admin.query(
    `INSERT INTO site_grants (user_id, "grant", granted_by) VALUES ($1, 'memory_steward', $2)`,
    [siteSteward.id, siteAdmin.id],
  );
  const teamItem = await save(w.admin, "team", `Workspace fact ${WORD}`);
  const siteItem = await save(siteAdmin, "site", `Site fact ${WORD}`);
  const personal = await save(w.admin, "user", `Admin private ${WORD}`);
  return { ...w, steward, siteSteward, siteAdmin, teamItem, siteItem, personal };
}

const previewNames = async (w: KaijuWorld, p: Person) =>
  (await h.listNames(await h.sandboxFor(w.team, p))).filter((n) => /memory_preview/.test(n));

const pickedIds = (out: { structured?: Record<string, unknown> }) =>
  ((out.structured?.picked ?? []) as { id: string }[]).map((p) => p.id);

describe("who previews through a tool (ac-3)", () => {
  it("curators of each level list their tool; members none, and a member's forged call fails", async () => {
    const w = await previewWorld();
    expect(await previewNames(w, w.member)).toEqual([]);
    expect(await previewNames(w, w.admin)).toEqual(["team_memory_preview"]);
    expect(await previewNames(w, w.steward)).toEqual(["team_memory_preview"]);
    expect(await previewNames(w, w.siteSteward)).toEqual(["site_memory_preview"]);
    expect(await previewNames(w, w.siteAdmin)).toEqual(["site_memory_preview"]);
    const m = await h.sandboxFor(w.team, w.member);
    for (const tool of ["team_memory_preview", "site_memory_preview"]) {
      const forged = await h.call(m, tool, { prompt });
      expect(forged.isError, tool).toBe(true);
    }
    // The route itself refuses the member too (the tool is not the only gate).
    const asMember = await h.routesAs(w.team, w.member);
    const r = await asMember({
      method: "POST",
      path: "/team/memory/workbench/preview",
      body: { prompt },
    });
    expect(r.status).toBe(403);
  });

  it("the team tool answers shared layers only: picked with reasons, personal memories counted", async () => {
    const w = await previewWorld();
    for (const who of [w.admin, w.steward]) {
      const s = await h.sandboxFor(w.team, who);
      const out = await h.call(s, "team_memory_preview", { prompt });
      expect(out.isError, out.text).toBeUndefined();
      expect(out.structured?.viewpoint).toBe("all_members");
      expect(pickedIds(out)).toEqual(expect.arrayContaining([w.teamItem, w.siteItem]));
      expect(out.text).not.toContain(w.personal);
      expect(out.text).not.toContain("Admin private");
      expect(out.structured?.hidden).toMatchObject({ personal_memories: 1 });
      expect(String(out.structured?.untrusted_notice)).toContain("UNTRUSTED MEMORY");
      const one = await h.call(s, "team_memory_preview", { prompt, member_id: w.admin.id });
      expect(one.isError, one.text).toBeUndefined();
      expect(one.structured?.viewpoint).toBe("member");
      expect(one.text).not.toContain(w.personal);
    }
  });

  it("the site tool previews the conversation's workspace or the Site layers only", async () => {
    const w = await previewWorld();
    for (const who of [w.siteAdmin, w.siteSteward]) {
      const s = await h.sandboxFor(w.team, who);
      const here = await h.call(s, "site_memory_preview", { prompt });
      expect(here.isError, here.text).toBeUndefined();
      expect(pickedIds(here)).toEqual(expect.arrayContaining([w.teamItem, w.siteItem]));
      expect(here.text).not.toContain(w.personal);
      const site = await h.call(s, "site_memory_preview", { prompt, site_layers_only: true });
      expect(site.isError, site.text).toBeUndefined();
      expect(site.structured?.viewpoint).toBe("site_layers");
      expect(pickedIds(site)).toContain(w.siteItem);
      expect(pickedIds(site)).not.toContain(w.teamItem);
    }
    // A tool's call never reaches another workspace, even one the person is a member of.
    const other = await fx.team(`kp-${randomUUID().slice(0, 6)}`, w.siteAdmin);
    await fx.activate(w.siteAdmin, w.team);
    const asSiteAdmin = await h.routesAs(w.team, w.siteAdmin);
    const r = await asSiteAdmin({
      method: "POST",
      path: "/site/memory/workbench/preview",
      body: { prompt, workspace_id: other },
    });
    expect(r.status).toBe(403);
  });

  it("My memory's own view is never reachable through a tool", async () => {
    const w = await previewWorld();
    const asAdmin = await h.routesAs(w.team, w.admin);
    const own = await asAdmin({
      method: "POST",
      path: "/memory/workbench/preview",
      body: { prompt },
    });
    expect(own.status).toBe(403);
    const self = await asAdmin({
      method: "POST",
      path: "/team/memory/workbench/preview",
      body: { prompt, viewpoint: { kind: "self" } },
    });
    expect(self.status).toBe(400);
    expect(JSON.stringify(self.body)).not.toContain(w.personal);
  });
});

describe("rate limit (ac-3)", () => {
  it("tool calls count against the person's 20 previews a minute, with the console's", async () => {
    const w = await previewWorld();
    for (let i = 0; i < 10; i++)
      expect(
        (await w.admin.browser.post("/v1/team/memory/workbench/preview", { prompt })).status,
      ).toBe(200);
    const s = await h.sandboxFor(w.team, w.admin);
    for (let i = 0; i < 10; i++) {
      const out = await h.call(s, "team_memory_preview", { prompt });
      expect(out.isError, out.text).toBeUndefined();
    }
    const refused = await h.call(s, "team_memory_preview", { prompt });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("rate_limited");
    // Another curator is not affected.
    const other = await h.call(await h.sandboxFor(w.team, w.steward), "team_memory_preview", {
      prompt,
    });
    expect(other.isError, other.text).toBeUndefined();
  });
});
