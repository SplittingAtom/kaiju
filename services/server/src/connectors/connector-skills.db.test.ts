import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEnvelope } from "@kaiju/db";
import type { ProbeOptions, ProbeResult, SkillPresence } from "./probe.js";
import { refreshConnector } from "./refresh.js";
import type { TestBrowser } from "../testing/browser.js";
import { catalogSeed } from "../testing/catalog-seed.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-1017 (Skills over MCP MS-B, spec docs/specs/mcp-skills.md §5.4, §5.5, §10): the refresh
 * lists a connector's skills when its stored `server/discover` declares the extension, pins each
 * by its manifest in the site-wide `connector_skills`, applies the drift states (a missing skill
 * is gone only after `skills/get` says so, never from a truncated listing), and audits the first
 * listing, declines, skips and the drift event's `skills` field. No file is fetched.
 */
const must = <T>(v: T | undefined): T => {
  if (v === undefined) throw new Error("expected a value");
  return v;
};
const BASE = "/v1/site/connectors";
const D = (c: string) => `sha256:${c.repeat(64)}`;
const MODERN = (skills: boolean) => ({
  era: "modern" as const,
  version: "2026-07-28",
  discover: {
    capabilities: {
      tools: {},
      resources: {},
      ...(skills ? { extensions: { "io.modelcontextprotocol/skills": {} } } : {}),
    },
  },
});

interface Upstream {
  declares: boolean;
  skills: unknown[];
  invalid?: unknown[];
  truncated?: boolean;
  /** The proxy could not list skills. */
  skipped?: string;
  /** URIs `skills/get` still knows although the listing left them out (partial listings). */
  present?: Set<string>;
}
const upstreams = new Map<string, Upstream>();
const asked: (ProbeOptions | undefined)[] = [];
const checked: string[] = [];

const uriOf = (host: string, name: string) => `skill://${host}/${name}/SKILL.md`;
const entry = (host: string, name: string, digest = "a") => ({
  uri: uriOf(host, name),
  frontmatter: { name, description: `About ${name}`, "allowed-tools": "Bash" },
  resources: [
    { uri: uriOf(host, name), digest: D(digest), size: 100 },
    { uri: `skill://${host}/${name}/scripts/run.py`, digest: D("f"), size: 50 },
  ],
});

function answer(url: string, options: ProbeOptions | undefined): ProbeResult {
  const up = upstreams.get(new URL(url).hostname);
  if (!up) return { ok: false, failure: "unreachable" };
  asked.push(options);
  const base = { ok: true as const, tools: [], protocol: MODERN(up.declares) };
  if (options?.skills !== true) return base;
  if (up.skipped !== undefined) return { ...base, skillsSkipped: up.skipped };
  return {
    ...base,
    skills: { entries: up.skills, invalid: up.invalid ?? [], truncated: up.truncated === true },
  };
}

let h: Harness;
let root: TestBrowser;
let rootId = "";

beforeAll(async () => {
  h = await openHarness({
    envelope: must(loadEnvelope({ KAIJU_ENVELOPE_KEY: "e".repeat(48) })),
    connectors: { resolve: async () => ["93.184.216.34"] },
    connectorProbe: {
      probe: async (url, _key, _id, _kind, options) => answer(url, options),
      checkSkill: async (url, _key, _id, _kind, uri): Promise<SkillPresence> => {
        checked.push(uri);
        const up = upstreams.get(new URL(url).hostname);
        return up?.present?.has(uri) ? "present" : "gone";
      },
    },
  });
  rootId = await h.createUser("root@skills.test", "admin");
  root = await h.signIn("root@skills.test");
});
afterAll(async () => {
  await h?.close();
});

const db = () => h.deps.database.db;
const refresh = (id: string) =>
  refreshConnector(db(), h.deps.connectorProbe, id, { envelope: h.deps.envelope });
const rows = async (id: string) =>
  (
    await h.admin.query<{
      uri: string;
      name: string;
      state: string;
      manifest_hash: string | null;
      proposed: Record<string, unknown> | null;
      declined_reason: string | null;
      manifest: unknown[];
      frontmatter: Record<string, unknown>;
    }>(
      `SELECT uri, name, state, manifest_hash, proposed, declined_reason, manifest, frontmatter
         FROM connector_skills WHERE connector_id = $1 ORDER BY uri`,
      [id],
    )
  ).rows;
const events = async (action: string, connectorId: string) =>
  (
    await h.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE action = $1 AND target->>'connectorId' = $2 ORDER BY seq`,
      [action, connectorId],
    )
  ).rows.map((r) => r.target);

/** Registers (and so pins) a `none`-auth connector served by `up`. */
async function register(name: string, up: Upstream) {
  upstreams.set(`${name}.example`, up);
  const res = await root.post(BASE, { name, url: `https://${name}.example/mcp` });
  expect(res.status).toBe(201);
  return res.json.connector.id as string;
}

describe("listing and pinning (§5.4)", () => {
  it("lists skills when the stored discover declares the extension; the first listing is skills_pinned", async () => {
    const host = "sk-first";
    const id = await register(host, {
      declares: true,
      skills: [entry(host, "crm-report")],
      invalid: [{ index: 1, reason: "dynamic", uri: uriOf(host, "live"), name: "live" }],
    });
    asked.length = 0;
    expect(await refresh(id)).toEqual({ status: "unchanged" });
    expect(asked).toEqual([{ skills: true }]);
    const stored = await rows(id);
    expect(stored).toMatchObject([
      {
        uri: uriOf(host, "crm-report"),
        name: "crm-report",
        state: "proposed",
        proposed: null,
        declined_reason: null,
        frontmatter: { name: "crm-report", "allowed-tools": "Bash" },
      },
      { uri: uriOf(host, "live"), name: "live", state: "declined", declined_reason: "dynamic" },
    ]);
    expect(must(stored[0]).manifest_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(must(stored[0]).manifest).toHaveLength(2);
    expect(await events("mcp.connector.skills_pinned", id)).toEqual([
      { connectorId: id, name: host, skills: 1, declined: 1, truncated: false },
    ]);
    expect(await events("mcp.connector.skill_declined", id)).toEqual([
      {
        connectorId: id,
        name: host,
        skillUri: uriOf(host, "live"),
        skillName: "live",
        reason: "dynamic",
      },
    ]);
    expect(await events("mcp.connector.drift", id)).toEqual([]);
    // The same listing again changes nothing and audits nothing.
    expect(await refresh(id)).toEqual({ status: "unchanged" });
    expect(await events("mcp.connector.skill_declined", id)).toHaveLength(1);
    expect(checked).not.toContain(uriOf(host, "crm-report"));
  });

  it("does not ask for skills when the stored discover does not declare them", async () => {
    const id = await register("sk-none", { declares: false, skills: [entry("sk-none", "a")] });
    asked.length = 0;
    expect(await refresh(id)).toEqual({ status: "unchanged" });
    expect(asked).toEqual([undefined]);
    expect(await rows(id)).toEqual([]);
  });

  it("refuses an approved state without a Catalog version, and keeps no team data", async () => {
    const id = await register("sk-check", { declares: true, skills: [entry("sk-check", "a")] });
    await refresh(id);
    await expect(
      h.admin.query(`UPDATE connector_skills SET state = 'approved' WHERE connector_id = $1`, [id]),
    ).rejects.toThrow(/connector_skills_approved/);
    const cols = await h.admin.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'connector_skills'`,
    );
    expect(cols.rows.map((c) => c.column_name)).not.toContain("team_id");
  });
});

describe("drift (§5.5)", () => {
  it("reports changed, added and gone skills by name; a missing skill is gone only after skills/get", async () => {
    const host = "sk-drift";
    const up: Upstream = {
      declares: true,
      skills: [entry(host, "a"), entry(host, "b"), entry(host, "c")],
      present: new Set(),
    };
    const id = await register(host, up);
    await refresh(id);

    up.skills = [entry(host, "a", "b"), entry(host, "d")];
    up.present = new Set([uriOf(host, "c")]);
    checked.length = 0;
    expect(await refresh(id)).toMatchObject({
      status: "drifted",
      changed: 0,
      skills: { changed: 1, added: 1, removed: 1 },
    });
    expect(checked.sort()).toEqual([uriOf(host, "b"), uriOf(host, "c")]);
    expect((await rows(id)).map((r) => [r.name, r.state])).toEqual([
      ["a", "proposed"],
      ["b", "gone"],
      ["c", "proposed"],
      ["d", "proposed"],
    ]);
    const drift = await events("mcp.connector.drift", id);
    expect(drift.at(-1)?.skills).toEqual({ changed: ["a"], added: ["d"], removed: ["b"] });
    expect(drift.at(-1)).toMatchObject({ changed: [], added: [], removed: [] });

    // A truncated listing is partial: nothing is asked about or marked gone.
    up.skills = [entry(host, "a", "b")];
    up.truncated = true;
    checked.length = 0;
    expect(await refresh(id)).toEqual({ status: "unchanged" });
    expect(checked).toEqual([]);
    expect((await rows(id)).filter((r) => r.state === "gone").map((r) => r.name)).toEqual(["b"]);

    // Back in the listing: offered again.
    up.truncated = false;
    up.skills = [entry(host, "a", "b"), entry(host, "b"), entry(host, "c"), entry(host, "d")];
    expect(await refresh(id)).toMatchObject({ skills: { added: 1 } });
    expect((await rows(id)).map((r) => r.state)).toEqual([
      "proposed",
      "proposed",
      "proposed",
      "proposed",
    ]);
  });

  it("keeps an approved skill's pin while a change waits (MS-3), and is approved again when it changes back", async () => {
    const host = "sk-approved";
    const up: Upstream = { declares: true, skills: [entry(host, "a")] };
    const id = await register(host, up);
    await refresh(id);
    const { ids } = await catalogSeed(() => h.admin).catalogSkill(
      `${host}-a`,
      rootId,
      rootId,
      [["1.0.0", "approved"]],
    );
    await h.admin.query(
      `UPDATE connector_skills SET state = 'approved', approved_version_id = $2, pinned_by = $3
        WHERE connector_id = $1`,
      [id, ids["1.0.0"], rootId],
    );
    const [approved] = await rows(id);

    up.skills = [entry(host, "a", "c")];
    expect(await refresh(id)).toMatchObject({ skills: { changed: 1 } });
    const [drifted] = await rows(id);
    expect(drifted).toMatchObject({
      state: "drifted",
      manifest_hash: must(approved).manifest_hash,
      proposed: { name: "a" },
    });
    expect(drifted?.proposed?.manifest_hash).not.toBe(approved?.manifest_hash);
    // The same change again is no new event.
    expect(await refresh(id)).toEqual({ status: "unchanged" });
    expect(await events("mcp.connector.drift", id)).toHaveLength(1);

    up.skills = [entry(host, "a")];
    expect(await refresh(id)).toEqual({ status: "unchanged" });
    expect(await rows(id)).toMatchObject([{ state: "approved", proposed: null }]);
    expect(await events("mcp.connector.drift", id)).toHaveLength(1);
  });
});

describe("skips", () => {
  it("leaves the skills alone when they cannot be listed, audited when the skip begins", async () => {
    const host = "sk-skip";
    const up: Upstream = { declares: true, skills: [entry(host, "a")] };
    const id = await register(host, up);
    await refresh(id);
    const before = await rows(id);

    up.skipped = "rpc_error";
    up.skills = [];
    expect(await refresh(id)).toEqual({ status: "unchanged", skillsSkipped: "rpc_error" });
    expect(await refresh(id)).toEqual({ status: "unchanged", skillsSkipped: "rpc_error" });
    expect(await rows(id)).toEqual(before);
    expect(await events("mcp.connector.skills_skipped", id)).toEqual([
      { connectorId: id, name: host, reason: "rpc_error" },
    ]);
    const skippedCol = async () =>
      (
        await h.admin.query<{ skills_skipped: string | null }>(
          `SELECT skills_skipped FROM connectors WHERE id = $1`,
          [id],
        )
      ).rows[0]?.skills_skipped;
    expect(await skippedCol()).toBe("rpc_error");

    delete up.skipped;
    up.skills = [entry(host, "a")];
    expect(await refresh(id)).toEqual({ status: "unchanged" });
    expect(await skippedCol()).toBeNull();
  });

  it("drops a connector's skills when its URL changes (another server)", async () => {
    const host = "sk-moved";
    const id = await register(host, { declares: true, skills: [entry(host, "a")] });
    await refresh(id);
    expect(await rows(id)).toHaveLength(1);
    upstreams.set(`${host}-2.example`, { declares: true, skills: [] });
    const res = await root.patch(`${BASE}/${id}`, { url: `https://${host}-2.example/mcp` });
    expect(res.status).toBe(200);
    expect(await rows(id)).toEqual([]);
  });

  it("never stores a malformed entry, a duplicate or an entry without a URI", async () => {
    const host = "sk-bad";
    const id = await register(host, {
      declares: true,
      skills: [{ uri: "file:///etc/passwd", frontmatter: {}, resources: [] }, entry(host, "ok")],
      invalid: [{ index: 2, reason: "duplicate", uri: uriOf(host, "ok") }, { index: 3 }],
    });
    await refresh(id);
    expect((await rows(id)).map((r) => r.uri)).toEqual([uriOf(host, "ok")]);
  });
});
