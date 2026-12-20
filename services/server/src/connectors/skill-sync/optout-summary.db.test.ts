import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEnvelope } from "@kaiju/db";
import type { ProbeOptions, ProbeResult, SkillFilesResult } from "../probe.js";
import { refreshConnector } from "../refresh.js";
import { connectorSyncOnce, queueConnectorSkillSync } from "./run.js";
import type { TestBrowser } from "../../testing/browser.js";
import { openHarness, type Harness } from "../../testing/harness.js";
import { MemoryObjects } from "../../testing/memory-objects.js";

/**
 * KOBE-1027 (tenancy exception KOBE-1020/1027, user-approved 2026-12-20; spec mcp-skills §9): the
 * site-wide opt-out summary holds, per connector Catalog skill, the team id and name of each
 * Workspace that turned it off. The sync fills it per Workspace; Turn off / Turn on again change
 * it in the opt-out's own transaction; only a Site admin reads it. (A deleted Workspace's rows:
 * `workspace-deletion/settlement-verify.db.test.ts`.)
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
const skillMd = (name: string) =>
  `---\nname: ${name}\ndescription: About ${name}\n---\n# ${name}\n`;
const uriOf = (host: string, name: string) => `skill://${host}/${name}/SKILL.md`;
const upstreams = new Map<string, string[]>();
const hostOf = (url: string) => new URL(url).hostname.replace(/\.example$/, "");

function entryOf(host: string, name: string) {
  const bytes = enc(skillMd(name));
  return {
    uri: uriOf(host, name),
    frontmatter: { name, description: `About ${name}` },
    resources: [{ uri: uriOf(host, name), digest: digestOf(bytes), size: bytes.length }],
  };
}

function probeAnswer(url: string, options: ProbeOptions | undefined): ProbeResult {
  const served = upstreams.get(hostOf(url));
  if (!served) return { ok: false, failure: "unreachable" };
  const base = { ok: true as const, tools: [], protocol: MODERN };
  if (options?.skills !== true) return base;
  const entries = served.map((name) => entryOf(hostOf(url), name));
  return { ...base, skills: { entries, invalid: [], truncated: false } };
}

function readFiles(url: string, uri: string, files: readonly string[]): SkillFilesResult {
  const host = hostOf(url);
  const name = uri.split("/").at(-2) ?? "";
  if (!upstreams.get(host)?.includes(name)) return { ok: false, failure: "skill_not_found" };
  const bytes = enc(skillMd(name));
  return {
    ok: true,
    skill: entryOf(host, name),
    files: files.map((f) => ({ uri: f, digest: digestOf(bytes), size: bytes.length, bytes })),
  };
}

let h: Harness;
let root: TestBrowser;
let wa: TestBrowser;
let waId = "";

async function addTeam(name: string): Promise<string> {
  const id = randomUUID();
  await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, $3)`, [
    id,
    `os-${id.slice(0, 8)}`,
    name,
  ]);
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'team_admin')`,
    [id, waId],
  );
  return id;
}

async function inTeam(teamId: string): Promise<TestBrowser> {
  wa.team = teamId;
  expect((await wa.put("/v1/me/teams/active", { teamId })).status).toBe(200);
  return wa;
}

beforeAll(async () => {
  h = await openHarness({
    envelope: must(loadEnvelope({ KAIJU_ENVELOPE_KEY: "e".repeat(48) })),
    connectors: { resolve: async () => ["93.184.216.34"] },
    blobs: { objects: new MemoryObjects(), prefix: "" },
    connectorProbe: {
      probe: async (url, _key, _id, _kind, options) => probeAnswer(url, options),
      checkSkill: async () => "present",
      readSkillFiles: async (url, _secret, _id, _kind, uri, files) => readFiles(url, uri, files),
    },
  });
  await h.createUser("root@optsum.test", "admin");
  root = await h.signIn("root@optsum.test");
  waId = await h.createUser("wa@optsum.test");
  wa = await h.signIn("wa@optsum.test");
});
afterAll(async () => {
  await h?.close();
});

const db = () => h.deps.database.db;
const silent = { info: () => {}, warn: () => {}, error: () => {} };
const sync = () => connectorSyncOnce({ database: h.deps.database, log: silent });

/** A connector serving `names`, each approved; returns its id and the Catalog skill ids. */
async function approvedConnector(host: string, names: string[]) {
  upstreams.set(host, names);
  const res = await root.post(SITE, { name: host, url: `https://${host}.example/mcp` });
  expect(res.status).toBe(201);
  const id = res.json.connector.id as string;
  await refreshConnector(db(), h.deps.connectorProbe, id, { envelope: h.deps.envelope });
  const listed = (await root.get(`${SITE}/${id}/skills`)).json.skills as {
    id: string;
    name: string;
    waiting: { manifestHash: string } | null;
  }[];
  const skills: Record<string, string> = {};
  for (const s of listed) {
    await root.post(`${SITE}/${id}/skills/${s.id}/review`);
    const ok = await root.post(`${SITE}/${id}/skills/${s.id}/approve`, {
      manifestHash: s.waiting?.manifestHash,
    });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    skills[s.name] = ok.json.approved.skillId as string;
  }
  await sync();
  return { id, skills };
}

const enable = async (teamId: string, connectorId: string) => {
  const b = await inTeam(teamId);
  expect((await b.put(`/v1/team/connectors/${connectorId}`, { exposure: "all" })).status).toBe(200);
};

type Row = { skill_id: string; team_id: string; workspace_name: string };
const summaryOf = async (connectorId: string): Promise<Row[]> =>
  (
    await h.admin.query<Row>(
      `SELECT skill_id, team_id, workspace_name FROM connector_skill_optout_summary
        WHERE connector_id = $1 ORDER BY workspace_name, skill_id`,
      [connectorId],
    )
  ).rows;
const optoutsOf = async (teamId: string) =>
  (await h.admin.query(`SELECT skill_id FROM team_skill_optouts WHERE team_id = $1`, [teamId]))
    .rows;
const turnOff = async (teamId: string, skillId: string) =>
  (await inTeam(teamId)).post(`/v1/team/skills/connector-skills/${skillId}/turn-off`, {
    reason: "We have our own.",
  });
const turnOn = async (teamId: string, skillId: string) =>
  (await inTeam(teamId)).post(`/v1/team/skills/connector-skills/${skillId}/turn-on`, {});
const read = (b: TestBrowser, connectorId: string, skillId: string) =>
  b.get(`${SITE}/${connectorId}/catalog-skills/${skillId}/optouts`);

describe("the sync fills the summary per Workspace", () => {
  it("copies each Workspace's opt-outs with its name, idempotently, and follows them", async () => {
    const { id, skills } = await approvedConnector("os-sync", ["alpha", "beta"]);
    const alpha = must(skills.alpha);
    const beta = must(skills.beta);
    const a = await addTeam("Accounts");
    const b = await addTeam("Billing");
    // Opt-outs the summary has not seen yet (as an older install would have).
    await h.admin.query(
      `INSERT INTO team_skill_optouts (team_id, skill_id, opted_out_by, reason)
       VALUES ($1, $3, $4, 'private reason'), ($2, $3, $4, NULL), ($2, $5, $4, NULL)`,
      [a, b, alpha, waId, beta],
    );
    expect(await summaryOf(id)).toEqual([]);
    await db().transaction((tx) => queueConnectorSkillSync(tx, id, "approved"));
    await sync();
    const expected = [
      { skill_id: alpha, team_id: a, workspace_name: "Accounts" },
      { skill_id: alpha, team_id: b, workspace_name: "Billing" },
      { skill_id: beta, team_id: b, workspace_name: "Billing" },
    ];
    const sorted = (rows: Row[]) =>
      [...rows].sort((x, y) =>
        `${x.workspace_name}${x.skill_id}`.localeCompare(`${y.workspace_name}${y.skill_id}`),
      );
    expect(await summaryOf(id)).toEqual(sorted(expected));
    // Only the id and the name: no reason, no member.
    const columns = await h.admin.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_name = 'connector_skill_optout_summary' ORDER BY column_name`,
    );
    expect(columns.rows.map((c) => c.column_name)).toEqual([
      "connector_id",
      "skill_id",
      "team_id",
      "updated_at",
      "workspace_name",
    ]);

    // A rerun changes nothing; a cleared opt-out and a renamed Workspace follow on the next sync.
    await db().transaction((tx) => queueConnectorSkillSync(tx, id, "approved"));
    await sync();
    expect(await summaryOf(id)).toEqual(sorted(expected));
    await h.admin.query(`DELETE FROM team_skill_optouts WHERE team_id = $1 AND skill_id = $2`, [
      b,
      beta,
    ]);
    await h.admin.query(`UPDATE teams SET name = 'Accounts EU' WHERE id = $1`, [a]);
    await db().transaction((tx) => queueConnectorSkillSync(tx, id, "approved"));
    await sync();
    expect(await summaryOf(id)).toEqual([
      { skill_id: alpha, team_id: a, workspace_name: "Accounts EU" },
      { skill_id: alpha, team_id: b, workspace_name: "Billing" },
    ]);
  });
});

describe("Turn off / Turn on again change it in the opt-out's transaction", () => {
  it("adds the Workspace on Turn off and drops it on Turn on again", async () => {
    const { id, skills } = await approvedConnector("os-turn", ["gamma"]);
    const gamma = must(skills.gamma);
    const team = await addTeam("Customer Care");
    await enable(team, id);
    expect((await turnOff(team, gamma)).status).toBe(200);
    expect(await summaryOf(id)).toEqual([
      { skill_id: gamma, team_id: team, workspace_name: "Customer Care" },
    ]);
    // A repeat changes nothing.
    expect((await turnOff(team, gamma)).status).toBe(200);
    expect(await summaryOf(id)).toHaveLength(1);
    expect((await turnOn(team, gamma)).status).toBe(200);
    expect(await summaryOf(id)).toEqual([]);
  });

  it("rolls the opt-out back when the summary write fails, and the other way round", async () => {
    const { id, skills } = await approvedConnector("os-atomic", ["delta"]);
    const delta = must(skills.delta);
    const team = await addTeam("Atomic");
    await enable(team, id);
    // The summary refuses this Workspace: the opt-out must not commit without it.
    await h.admin.query(
      `ALTER TABLE connector_skill_optout_summary
         ADD CONSTRAINT optsum_test_refuse CHECK (team_id <> '${team}'::uuid)`,
    );
    try {
      expect((await turnOff(team, delta)).status).toBe(500);
      expect(await optoutsOf(team)).toEqual([]);
    } finally {
      await h.admin.query(
        `ALTER TABLE connector_skill_optout_summary DROP CONSTRAINT optsum_test_refuse`,
      );
    }
    expect((await turnOff(team, delta)).status).toBe(200);
    expect(await summaryOf(id)).toHaveLength(1);
    // Turn on again: a failing summary delete keeps the opt-out too.
    await h.admin.query(`
      CREATE FUNCTION optsum_test_refuse() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
      CREATE TRIGGER optsum_test_refuse BEFORE DELETE ON connector_skill_optout_summary
        FOR EACH ROW EXECUTE FUNCTION optsum_test_refuse();`);
    try {
      expect((await turnOn(team, delta)).status).toBe(500);
      expect(await optoutsOf(team)).toEqual([{ skill_id: delta }]);
    } finally {
      await h.admin.query(`
        DROP TRIGGER optsum_test_refuse ON connector_skill_optout_summary;
        DROP FUNCTION optsum_test_refuse();`);
    }
    expect((await turnOn(team, delta)).status).toBe(200);
    expect(await summaryOf(id)).toEqual([]);
  });
});

describe("only a Site admin reads it", () => {
  it("gives the Site admin the count and names, and refuses Workspace admins and members", async () => {
    const { id, skills } = await approvedConnector("os-read", ["eps"]);
    const eps = must(skills.eps);
    const t1 = await addTeam("Zeta Workspace");
    const t2 = await addTeam("alpha workspace");
    const going = await addTeam("Going away");
    for (const t of [t1, t2, going]) {
      await enable(t, id);
      expect((await turnOff(t, eps)).status).toBe(200);
    }
    // A Workspace being deleted is left out of the view.
    await h.admin.query(`SET session_replication_role = replica`);
    try {
      await h.admin.query(`UPDATE teams SET state = 'deleting' WHERE id = $1`, [going]);
    } finally {
      await h.admin.query(`SET session_replication_role = origin`);
    }

    const res = await read(root, id, eps);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      count: 2,
      workspaces: [
        { id: t2, name: "alpha workspace" },
        { id: t1, name: "Zeta Workspace" },
      ],
    });
    // Not a skill of that connector.
    expect((await read(root, id, randomUUID())).status).toBe(404);

    // A Workspace admin (of every one of these Workspaces) and a member are refused.
    await inTeam(t1);
    expect((await read(wa, id, eps)).status).toBe(403);
    await h.createUser("member@optsum.test");
    const m = await h.signIn("member@optsum.test");
    expect((await read(m, id, eps)).status).toBe(403);

    // The Catalog page offers the view to the Site admin only.
    const detail = await wa.get(`/v1/skills/catalog/${eps}`);
    expect(detail.status).toBe(200);
    expect(detail.json.canSeeOptouts).toBe(false);
    await h.admin.query(
      `INSERT INTO team_members (team_id, user_id, role)
       SELECT $1, id, 'member' FROM users WHERE email = 'root@optsum.test'`,
      [t1],
    );
    root.team = t1;
    expect((await root.put("/v1/me/teams/active", { teamId: t1 })).status).toBe(200);
    const asSite = await root.get(`/v1/skills/catalog/${eps}`);
    expect(asSite.status).toBe(200);
    expect(asSite.json.canSeeOptouts).toBe(true);
  });
});
