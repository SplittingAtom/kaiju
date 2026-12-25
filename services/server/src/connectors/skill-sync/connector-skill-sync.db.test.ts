import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEnvelope, withTeam } from "@kaiju/db";
import type { ProbeOptions, ProbeResult, SkillFilesResult } from "../probe.js";
import { refreshConnector } from "../refresh.js";
import { connectorSyncOnce, queueConnectorSkillSync } from "./run.js";
import { gateConnectorSkills } from "../../runs/connector-skill-gate.js";
import { loadSkillFacts } from "../../runs/resolver-input.js";
import type { TestBrowser } from "../../testing/browser.js";
import { openHarness, type Harness } from "../../testing/harness.js";
import { MemoryObjects } from "../../testing/memory-objects.js";

/**
 * KOBE-1019 (Skills over MCP MS-D, spec docs/specs/mcp-skills.md §5.2, §10, MS-2, MS-8): a
 * connector's approved skills follow it into every Workspace that has it on. The connector sync
 * installs on a skill's approval and when a Workspace turns the connector on (a new Workspace
 * too), removes on connector off, removal, a skill gone; skips a Workspace with its own skill of
 * the same name; resumes after its cursor and repeats nothing; Workspace admins can only turn a
 * skill off (sticky across connector off/on and re-approvals) and on again; at run start a skill
 * loads only where its member can use the connector.
 */
const must = <T>(v: T | undefined | null): T => {
  if (v === undefined || v === null) throw new Error("expected a value");
  return v;
};
const SITE = "/v1/site/connectors";
const MODERN = {
  era: "modern" as const,
  version: "2026-07-28",
  discover: {
    capabilities: {
      tools: {},
      resources: {},
      extensions: { "io.modelcontextprotocol/skills": {} },
    },
  },
};
const enc = (s: string) => new TextEncoder().encode(s);
const digestOf = (b: Uint8Array) => `sha256:${createHash("sha256").update(b).digest("hex")}`;
const skillMd = (name: string, note = "") =>
  `---\nname: ${name}\ndescription: About ${name}\n---\n# ${name}\n\nUse the tools well.${note}\n`;
const uriOf = (host: string, name: string, path = "SKILL.md") => `skill://${host}/${name}/${path}`;

/** What each fake server lists: skill name → SKILL.md note (a change makes a new manifest). */
const upstreams = new Map<string, Map<string, string>>();
const gone = new Set<string>();

function entryOf(host: string, name: string, note: string) {
  const bytes = enc(skillMd(name, note));
  return {
    uri: uriOf(host, name),
    frontmatter: { name, description: `About ${name}` },
    resources: [{ uri: uriOf(host, name), digest: digestOf(bytes), size: bytes.length }],
  };
}
const hostOf = (url: string) => new URL(url).hostname.replace(/\.example$/, "");

function probeAnswer(url: string, options: ProbeOptions | undefined): ProbeResult {
  const served = upstreams.get(hostOf(url));
  if (!served) return { ok: false, failure: "unreachable" };
  const base = { ok: true as const, tools: [], protocol: MODERN };
  if (options?.skills !== true) return base;
  const entries = [...served].map(([name, note]) => entryOf(hostOf(url), name, note));
  return { ...base, skills: { entries, invalid: [], truncated: false } };
}

function readFiles(url: string, uri: string, files: readonly string[]): SkillFilesResult {
  const host = hostOf(url);
  const name = uri.split("/").at(-2) ?? "";
  const note = upstreams.get(host)?.get(name);
  if (note === undefined) return { ok: false, failure: "skill_not_found" };
  const entry = entryOf(host, name, note);
  const bytes = enc(skillMd(name, note));
  return {
    ok: true,
    skill: entry,
    files: files.map((f) => ({ uri: f, digest: digestOf(bytes), size: bytes.length, bytes })),
  };
}

let h: Harness;
let root: TestBrowser;
let wa: TestBrowser;
let waId = "";
const objects = new MemoryObjects();
const teams = new Map<string, string>();

async function addTeam(slug: string): Promise<string> {
  const id = randomUUID();
  await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, $2)`, [id, slug]);
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'team_admin')`,
    [id, waId],
  );
  teams.set(slug, id);
  return id;
}

/** The Workspace admin's browser in a team. */
async function inTeam(teamId: string): Promise<TestBrowser> {
  wa.team = teamId;
  expect((await wa.put("/v1/me/teams/active", { teamId })).status).toBe(200);
  return wa;
}

beforeAll(async () => {
  h = await openHarness({
    envelope: must(loadEnvelope({ KAIJU_ENVELOPE_KEY: "e".repeat(48) })),
    connectors: { resolve: async () => ["93.184.216.34"] },
    blobs: { objects, prefix: "" },
    connectorProbe: {
      probe: async (url, _key, _id, _kind, options) => probeAnswer(url, options),
      checkSkill: async (_url, _secret, _id, _kind, uri) => (gone.has(uri) ? "gone" : "present"),
      readSkillFiles: async (url, _secret, _id, _kind, uri, files) => readFiles(url, uri, files),
    },
  });
  await h.createUser("root@sync.test", "admin");
  root = await h.signIn("root@sync.test");
  waId = await h.createUser("wa@sync.test");
  await addTeam("sync-a");
  await addTeam("sync-b");
  wa = await h.signIn("wa@sync.test");
});
afterAll(async () => {
  await h?.close();
});

const db = () => h.deps.database.db;
const sync = () => connectorSyncOnce({ database: h.deps.database, log: silent });
const silent = { info: () => {}, warn: () => {}, error: () => {} };
const refresh = (id: string) =>
  refreshConnector(db(), h.deps.connectorProbe, id, { envelope: h.deps.envelope });

/** Registers a connector serving `names`, lists them; returns its id. */
async function connector(host: string, names: string[]): Promise<string> {
  upstreams.set(host, new Map(names.map((n) => [n, ""])));
  const res = await root.post(SITE, { name: host, url: `https://${host}.example/mcp` });
  expect(res.status).toBe(201);
  const id = res.json.connector.id as string;
  await refresh(id);
  return id;
}

/** Opens the review of the skill named `name` and approves what waits. */
async function approve(connectorId: string, name: string): Promise<string> {
  const listed = (await root.get(`${SITE}/${connectorId}/skills`)).json.skills as {
    id: string;
    name: string;
    waiting: { manifestHash: string } | null;
  }[];
  const s = must(listed.find((x) => x.name === name));
  await root.post(`${SITE}/${connectorId}/skills/${s.id}/review`);
  const res = await root.post(`${SITE}/${connectorId}/skills/${s.id}/approve`, {
    manifestHash: s.waiting?.manifestHash,
  });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json.approved.skillId as string;
}

const enable = async (teamId: string, connectorId: string) => {
  const b = await inTeam(teamId);
  const res = await b.put(`/v1/team/connectors/${connectorId}`, { exposure: "all" });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json;
};
const disable = async (teamId: string, connectorId: string) => {
  const b = await inTeam(teamId);
  expect((await b.delete(`/v1/team/connectors/${connectorId}`)).status).toBeLessThan(300);
};

type Install = { origin: string; access: string; pin_mode: string; installed_by: string | null };
async function placementOf(teamId: string, skillId: string): Promise<Install | undefined> {
  const { rows } = await h.admin.query<Install>(
    `SELECT origin::text AS origin, access::text AS access, pin_mode::text AS pin_mode,
            installed_by FROM team_skill_installs WHERE team_id = $1 AND skill_id = $2`,
    [teamId, skillId],
  );
  return rows[0];
}
const teamEvents = async (action: string, teamId: string, skillId: string) =>
  (
    await h.admin.query<{ target: Record<string, unknown>; actor_kind: string | null }>(
      `SELECT target, actor_kind FROM audit_log
        WHERE action = $1 AND team_id = $2 AND target->>'skillId' = $3 ORDER BY seq`,
      [action, teamId, skillId],
    )
  ).rows;

async function connectorSkills(teamId: string) {
  const b = await inTeam(teamId);
  const res = await b.get("/v1/team/skills/installs");
  expect(res.status).toBe(200);
  return res.json as {
    installs: { skillId: string }[];
    removedDefaults: { skillId: string }[];
    connectorSkills: { skillId: string; state: string; optOut: unknown; skillName: string }[];
  };
}

describe("installs follow the connector (MS-2)", () => {
  it("installs on approval only where the connector is on: On by default, Track latest, by Kaiju", async () => {
    const id = await connector("sy-approve", ["crm-report"]);
    const a = must(teams.get("sync-a"));
    const b = must(teams.get("sync-b"));
    const before = await enable(a, id);
    expect(before.connector.skills).toBe(0);
    const skillId = await approve(id, "crm-report");
    expect(await sync()).toBeGreaterThan(0);
    expect(await placementOf(a, skillId)).toEqual({
      origin: "connector",
      access: "default_on",
      pin_mode: "latest",
      installed_by: null,
    });
    expect(await placementOf(b, skillId)).toBeUndefined();
    const audited = await teamEvents("skill.connector.added", a, skillId);
    expect(audited).toHaveLength(1);
    expect(audited[0]?.target).toMatchObject({
      name: "sy-approve-crm-report",
      connectorName: "sy-approve",
      reason: "approved",
      semver: "1.0.0",
    });
    const listed = await connectorSkills(a);
    expect(listed.installs.map((i) => i.skillId)).not.toContain(skillId);
    expect(listed.connectorSkills).toEqual([
      expect.objectContaining({ skillId, state: "on", skillName: "crm-report", optOut: null }),
    ]);
    // A connector skill is never configured or uninstalled by hand.
    const put = await wa.put(`/v1/team/skills/installs/${skillId}`, {
      version: "1.0.0",
      pinMode: "pinned",
      access: "required",
    });
    expect(put.status).toBe(409);
    const del = await wa.delete(`/v1/team/skills/installs/${skillId}`);
    expect(del.status).toBe(409);
    expect(del.json.code).toBe("connector_skill");
    await expect(
      h.admin.query(
        `UPDATE team_skill_installs SET access = 'required' WHERE team_id = $1 AND skill_id = $2`,
        [a, skillId],
      ),
    ).rejects.toMatchObject({ constraint: "team_skill_installs_connector" });
  });

  it("installs when a Workspace (a new one too) turns the connector on, removes when it turns it off", async () => {
    const id = await connector("sy-toggle", ["weekly"]);
    const skillId = await approve(id, "weekly");
    await sync();
    const fresh = await addTeam("sync-new");
    const on = await enable(fresh, id);
    expect(on.connector.skills).toBe(1);
    expect((await placementOf(fresh, skillId))?.origin).toBe("connector");
    expect((await teamEvents("skill.connector.added", fresh, skillId))[0]?.target).toMatchObject({
      reason: "connector_on",
    });
    await disable(fresh, id);
    expect(await placementOf(fresh, skillId)).toBeUndefined();
    expect((await teamEvents("skill.connector.removed", fresh, skillId))[0]?.target).toMatchObject({
      reason: "connector_off",
    });
  });

  it("skips a Workspace with its own skill of the same name, and shows the conflict", async () => {
    const id = await connector("sy-clash", ["notes"]);
    const skillId = await approve(id, "notes");
    const team = await addTeam("sync-clash");
    await h.admin.query(
      `INSERT INTO team_skills (team_id, owner_user_id, slug, description, latest_version)
       VALUES ($1, $2, 'sy-clash-notes', 'ours', 1)`,
      [team, waId],
    );
    await enable(team, id);
    expect(await placementOf(team, skillId)).toBeUndefined();
    expect(await teamEvents("skill.connector.name_conflict", team, skillId)).toHaveLength(1);
    expect((await connectorSkills(team)).connectorSkills).toEqual([
      expect.objectContaining({ skillId, state: "name_conflict" }),
    ]);
  });

  it("removes installs when the skill is gone, brings them back when it returns", async () => {
    const host = "sy-gone";
    const id = await connector(host, ["daily"]);
    const skillId = await approve(id, "daily");
    const team = await addTeam("sync-gone");
    await enable(team, id);
    expect(await placementOf(team, skillId)).toBeDefined();
    upstreams.set(host, new Map());
    gone.add(uriOf(host, "daily"));
    await refresh(id);
    await sync();
    expect(await placementOf(team, skillId)).toBeUndefined();
    expect((await teamEvents("skill.connector.removed", team, skillId))[0]?.target).toMatchObject({
      reason: "skill_gone",
    });
    upstreams.set(host, new Map([["daily", ""]]));
    gone.clear();
    await refresh(id);
    await sync();
    expect((await placementOf(team, skillId))?.origin).toBe("connector");
    expect((await teamEvents("skill.connector.added", team, skillId)).at(-1)?.target).toMatchObject(
      { reason: "skill_back" },
    );
  });

  it("archives the Catalog skill and removes every install when the connector is removed", async () => {
    const id = await connector("sy-removed", ["brief"]);
    const skillId = await approve(id, "brief");
    const team = await addTeam("sync-removed");
    await enable(team, id);
    expect((await root.delete(`${SITE}/${id}`)).status).toBeLessThan(300);
    const { rows } = await h.admin.query<{ status: string }>(
      `SELECT status::text AS status FROM registry_skills WHERE id = $1`,
      [skillId],
    );
    expect(rows[0]?.status).toBe("archived");
    await sync();
    expect(await placementOf(team, skillId)).toBeUndefined();
    expect((await teamEvents("skill.connector.removed", team, skillId))[0]?.target).toMatchObject({
      reason: "connector_removed",
    });
    const site = await h.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE action = 'mcp.connector.removed'
         AND target->>'connectorId' = $1`,
      [id],
    );
    expect(site.rows[0]?.target).toMatchObject({ skillsArchived: 1 });
  });
});

describe("the sync job (resumable, idempotent)", () => {
  it("resumes after its cursor and a rerun changes nothing", async () => {
    const id = await connector("sy-resume", ["resume"]);
    const ids = [await addTeam("sync-r1"), await addTeam("sync-r2"), await addTeam("sync-r3")];
    for (const t of ids) await enable(t, id);
    const skillId = await approve(id, "resume");
    // The approval queued a job; it crashed after the lowest of these teams (cursor written).
    const sorted = [...ids].sort();
    const cursor = must(sorted[0]);
    await h.admin.query(
      `UPDATE connector_skill_syncs SET status = 'running', started_at = now(), after_team_id = $2
        WHERE connector_id = $1 AND status = 'queued'`,
      [id, cursor],
    );
    await sync();
    expect(await placementOf(cursor, skillId)).toBeUndefined();
    for (const t of sorted.slice(1))
      expect((await placementOf(t, skillId))?.origin).toBe("connector");
    const job = await h.admin.query<{ status: string; added: number }>(
      `SELECT status, added FROM connector_skill_syncs WHERE connector_id = $1`,
      [id],
    );
    expect(job.rows).toEqual([{ status: "done", added: 2 }]);

    // A second job reaches the skipped team and repeats nothing elsewhere.
    const jobId = await db().transaction((tx) => queueConnectorSkillSync(tx, id, "approved"));
    await sync();
    expect((await placementOf(cursor, skillId))?.origin).toBe("connector");
    const again = await h.admin.query<{ added: number; removed: number }>(
      `SELECT added, removed FROM connector_skill_syncs WHERE id = $1`,
      [jobId],
    );
    expect(again.rows[0]).toEqual({ added: 1, removed: 0 });
    for (const t of ids)
      expect(await teamEvents("skill.connector.added", t, skillId)).toHaveLength(1);
    const synced = await h.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE action = 'mcp.connector.skills_synced'
         AND target->>'connectorId' = $1 ORDER BY seq`,
      [id],
    );
    // One install: a Workspace count of 1 or 2 is masked (SK26) only for opt-outs and conflicts.
    expect(synced.rows.at(-1)?.target).toMatchObject({ reason: "approved", added: 1 });
  });
});

describe("a batch of several Workspaces and skills (KOBE-1106)", () => {
  it("installs each skill where it belongs when one Workspace opted out and one has a name clash, then removes them all", async () => {
    const host = "sy-two";
    const id = await connector(host, ["alpha", "beta"]);
    const t = [await addTeam("sync-two1"), await addTeam("sync-two2"), await addTeam("sync-two3")];
    for (const team of t) await enable(team, id);
    const [t1, t2, t3] = t as [string, string, string];
    // t3 has its own skill named like beta; t2 turns alpha off before beta arrives.
    await h.admin.query(
      `INSERT INTO team_skills (team_id, owner_user_id, slug, description, latest_version)
       VALUES ($1, $2, 'sy-two-beta', 'ours', 1)`,
      [t3, waId],
    );
    const alpha = await approve(id, "alpha");
    await sync();
    const b2 = await inTeam(t2);
    expect((await b2.post(`/v1/team/skills/connector-skills/${alpha}/turn-off`, {})).status).toBe(
      200,
    );
    const beta = await approve(id, "beta");
    await sync();

    for (const team of [t1, t3]) expect((await placementOf(team, alpha))?.origin).toBe("connector");
    expect(await placementOf(t2, alpha)).toBeUndefined();
    for (const team of [t1, t2]) expect((await placementOf(team, beta))?.origin).toBe("connector");
    expect(await placementOf(t3, beta)).toBeUndefined();
    expect(await teamEvents("skill.connector.name_conflict", t3, beta)).toHaveLength(1);
    // Each Workspace's own step wrote its own line, only for its own opt-out.
    const summary = await h.admin.query<{ team_id: string; skill_id: string }>(
      `SELECT team_id, skill_id FROM connector_skill_optout_summary WHERE connector_id = $1`,
      [id],
    );
    expect(summary.rows).toEqual([{ team_id: t2, skill_id: alpha }]);

    // Removing the connector removes both skills' installs in all Workspaces in one job.
    expect((await root.delete(`${SITE}/${id}`)).status).toBeLessThan(300);
    await sync();
    for (const team of t) {
      expect(await placementOf(team, alpha)).toBeUndefined();
      expect(await placementOf(team, beta)).toBeUndefined();
    }
    for (const [team, skill] of [
      [t1, alpha],
      [t3, alpha],
      [t1, beta],
      [t2, beta],
    ] as const) {
      expect(
        (await teamEvents("skill.connector.removed", team, skill))[0]?.target,
        `${team} ${skill}`,
      ).toMatchObject({ reason: "connector_removed" });
    }
    const jobs = await h.admin.query<{ removed: number; status: string }>(
      `SELECT removed, status FROM connector_skill_syncs
        WHERE connector_id = $1 AND reason = 'connector_removed'`,
      [id],
    );
    expect(jobs.rows).toEqual([{ removed: 4, status: "done" }]);
  });
});

describe("Turn off in this Workspace / Turn on again (sticky opt-out)", () => {
  it("keeps the opt-out across connector off/on and re-approval; Turn on again installs", async () => {
    const host = "sy-optout";
    const id = await connector(host, ["digest"]);
    const skillId = await approve(id, "digest");
    const team = await addTeam("sync-optout");
    await enable(team, id);
    const b = await inTeam(team);
    const off = await b.post(`/v1/team/skills/connector-skills/${skillId}/turn-off`, {
      reason: "We use our own digest.",
    });
    expect(off.status).toBe(200);
    expect(off.json).toEqual({ state: "off" });
    expect(await placementOf(team, skillId)).toBeUndefined();
    expect((await teamEvents("skill.connector.opted_out", team, skillId))[0]?.target).toMatchObject(
      {
        reasonGiven: true,
      },
    );
    const listed = (await connectorSkills(team)).connectorSkills;
    expect(listed).toEqual([
      expect.objectContaining({
        skillId,
        state: "off",
        optOut: expect.objectContaining({ reason: "We use our own digest." }),
      }),
    ]);
    // Not a removed default either.
    expect((await connectorSkills(team)).removedDefaults).toEqual([]);

    await disable(team, id);
    await enable(team, id);
    expect(await placementOf(team, skillId)).toBeUndefined();
    expect((await connectorSkills(team)).connectorSkills[0]?.state).toBe("off");

    // A re-approval (a changed manifest) reaches every Workspace but this one.
    upstreams.set(host, new Map([["digest", " Revised."]]));
    await refresh(id);
    await approve(id, "digest");
    await sync();
    expect(await placementOf(team, skillId)).toBeUndefined();

    const back = await b.post(`/v1/team/skills/connector-skills/${skillId}/turn-on`, {});
    expect(back.status).toBe(200);
    expect(back.json).toEqual({ state: "on" });
    expect((await placementOf(team, skillId))?.origin).toBe("connector");
    expect(await teamEvents("skill.connector.opted_in", team, skillId)).toHaveLength(1);
    expect((await teamEvents("skill.connector.added", team, skillId)).at(-1)?.target).toMatchObject(
      { reason: "turned_on", semver: "1.0.1" },
    );
    const again = await b.post(`/v1/team/skills/connector-skills/${skillId}/turn-on`, {});
    expect(again.status).toBe(404);
  });

  it("leaves members their own switch, and needs a Workspace admin to turn a skill off", async () => {
    const id = await connector("sy-member", ["helper"]);
    const skillId = await approve(id, "helper");
    const team = await addTeam("sync-member");
    await enable(team, id);
    await h.createUser("m@sync.test");
    const memberId = (
      await h.admin.query<{ id: string }>(`SELECT id FROM users WHERE email = 'm@sync.test'`)
    ).rows[0]?.id;
    await h.admin.query(
      `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member')`,
      [team, memberId],
    );
    const m = await h.signIn("m@sync.test");
    m.team = team;
    await m.put("/v1/me/teams/active", { teamId: team });
    const refused = await m.post(`/v1/team/skills/connector-skills/${skillId}/turn-off`, {});
    expect(refused.status).toBe(403);
    const choices = await m.get("/v1/me/skills/enablements");
    const catalog = (choices.json.catalog ?? []) as { skillId: string; enabled: boolean }[];
    expect(catalog.find((c) => c.skillId === skillId)).toMatchObject({ enabled: true });
  });
});

describe("run start (MS-8)", () => {
  it("leaves a connector skill out where its member cannot use the connector", async () => {
    const id = await connector("sy-run", ["runbook"]);
    await approve(id, "runbook");
    const team = await addTeam("sync-run");
    await enable(team, id);
    const name = "sy-run-runbook";
    await withTeam(db(), team, async (tx) => {
      const offered = await loadSkillFacts(tx, {
        teamId: team,
        userId: waId,
        agentSkillNames: [],
        personalSkillsDisabled: false,
      });
      expect(offered.offered.map((s) => s.name)).toContain(name);
      const usable = await gateConnectorSkills(tx, offered, new Set([id]));
      expect(usable.facts.offered.map((s) => s.name)).toContain(name);
      expect(usable.leftOut).toEqual([]);
      const unusable = await gateConnectorSkills(tx, offered, new Set());
      expect(unusable.facts.offered.map((s) => s.name)).not.toContain(name);
      expect(unusable.leftOut).toEqual([{ name, connector: "sy-run" }]);

      const named = await loadSkillFacts(tx, {
        teamId: team,
        userId: waId,
        agentSkillNames: [name],
        personalSkillsDisabled: false,
      });
      expect(named.agentCatalog.map((s) => s.name)).toEqual([name]);
      const gated = await gateConnectorSkills(tx, named, new Set());
      expect(gated.facts.agentCatalog).toEqual([]);
      expect(gated.facts.agentOmissions).toContainEqual({ name, reason: "not_user_connected" });
    });
  });
});

describe("never by hand (MS-2)", () => {
  it("refuses a member's Add for me and Request for team of a connector skill", async () => {
    const id = await connector("sy-hand", ["manual"]);
    const skillId = await approve(id, "manual");
    const team = await addTeam("sync-hand");
    const b = await inTeam(team);
    const add = await b.put(`/v1/me/skills/adds/${skillId}`, {
      version: "1.0.0",
      pinMode: "pinned",
    });
    expect(add.status).toBe(404);
    const ask = await b.post(`/v1/skills/catalog/${skillId}/request`, {});
    expect(ask.status).toBe(404);
  });
});
