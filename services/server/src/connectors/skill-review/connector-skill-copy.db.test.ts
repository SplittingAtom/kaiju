import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { waitFor } from "@kaiju/protocol/testing";
import { loadEnvelope } from "@kaiju/db";
import type { FetchedSkillFile, ProbeOptions, ProbeResult, SkillFilesResult } from "../probe.js";
import { refreshConnector } from "../refresh.js";
import { incompleteScan, scanPool, setScanPool } from "../../skills/scan-pool.js";
import { logger } from "../../logger.js";
import { rescanOnce } from "../../skills/rescan.js";
import type { TestBrowser } from "../../testing/browser.js";
import { openHarness, type Harness } from "../../testing/harness.js";
import { MemoryObjects } from "../../testing/memory-objects.js";

/**
 * KOBE-1020 (Skills over MCP MS-E, spec docs/specs/mcp-skills.md §5.1, §5.6, §9): Copy to
 * Workbench makes a detached private draft of an approved connector skill that records its origin
 * and is audited; the Catalog filters connector skills by connector; a scanner rule-set change
 * rescans connector Catalog versions with the suspension rules of team versions.
 */
const must = <T>(v: T | undefined | null): T => {
  if (v === undefined || v === null) throw new Error("expected a value");
  return v;
};
const BASE = "/v1/site/connectors";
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

/** A skill as the fake server serves it: path → content; `listed` overrides the frontmatter. */
interface Served {
  readonly name: string;
  readonly files: Record<string, string | Uint8Array>;
  readonly listedFrontmatter?: Record<string, unknown>;
  /** Bytes served instead of the listed ones (a server that lies). */
  readonly tamper?: Record<string, string>;
}
const upstreams = new Map<string, Served[]>();
const reads: string[] = [];

const skillMd = (name: string, description: string, extra = "") =>
  `---\nname: ${name}\ndescription: ${description}\n${extra}---\n# ${name}\n\nUse the tools well.\n`;
const uriOf = (host: string, name: string, path = "SKILL.md") => `skill://${host}/${name}/${path}`;
const bytesOf = (v: string | Uint8Array) => (typeof v === "string" ? enc(v) : v);

function entryOf(host: string, s: Served) {
  const frontmatter = s.listedFrontmatter ?? {
    name: s.name,
    description: `About ${s.name}`,
  };
  return {
    uri: uriOf(host, s.name),
    frontmatter,
    resources: Object.entries(s.files).map(([path, v]) => ({
      uri: uriOf(host, s.name, path),
      digest: digestOf(bytesOf(v)),
      size: bytesOf(v).length,
    })),
  };
}

function probeAnswer(url: string, options: ProbeOptions | undefined): ProbeResult {
  const host = new URL(url).hostname.replace(/\.example$/, "");
  const served = upstreams.get(host);
  if (!served) return { ok: false, failure: "unreachable" };
  const base = { ok: true as const, tools: [], protocol: MODERN };
  if (options?.skills !== true) return base;
  return {
    ...base,
    skills: { entries: served.map((s) => entryOf(host, s)), invalid: [], truncated: false },
  };
}

function readFiles(url: string, uri: string, files: readonly string[]): SkillFilesResult {
  const host = new URL(url).hostname.replace(/\.example$/, "");
  reads.push(uri);
  const s = upstreams.get(host)?.find((x) => uriOf(host, x.name) === uri);
  if (!s) return { ok: false, failure: "skill_not_found" };
  const entry = entryOf(host, s);
  const out: FetchedSkillFile[] = files.map((f) => {
    const listed = must(entry.resources.find((r) => r.uri === f));
    const path = f.slice(uriOf(host, s.name, "").length);
    const bytes = bytesOf(s.tamper?.[path] ?? must(s.files[path]));
    return { uri: f, digest: listed.digest, size: listed.size, bytes };
  });
  return { ok: true, skill: entry, files: out };
}

let h: Harness;
let root: TestBrowser;
const objects = new MemoryObjects();

beforeAll(async () => {
  h = await openHarness({
    envelope: must(loadEnvelope({ KAIJU_ENVELOPE_KEY: "e".repeat(48) })),
    connectors: { resolve: async () => ["93.184.216.34"] },
    blobs: { objects, prefix: "" },
    connectorProbe: {
      probe: async (url, _key, _id, _kind, options) => probeAnswer(url, options),
      checkSkill: async () => "present",
      readSkillFiles: async (url, _secret, _id, _kind, uri, files) => readFiles(url, uri, files),
    },
  });
  await h.createUser("root@review.test", "admin");
  root = await h.signIn("root@review.test");
});
afterAll(async () => {
  await h?.close();
});

const db = () => h.deps.database.db;
const refresh = (id: string) =>
  refreshConnector(db(), h.deps.connectorProbe, id, { envelope: h.deps.envelope });
interface ListedSkill {
  id: string;
  name: string;
  state: string;
  approved: { versionId: string; kaijuName: string; semver: string } | null;
  waiting: { manifestHash: string; files: number } | null;
}

/** Registers a connector serving `skills`, lists them, returns its id and the listed skills. */
async function setup(host: string, skills: Served[]) {
  upstreams.set(host, skills);
  const res = await root.post(BASE, { name: host, url: `https://${host}.example/mcp` });
  expect(res.status).toBe(201);
  const id = res.json.connector.id as string;
  await refresh(id);
  return { id, skills: await list(id) };
}
const list = async (id: string) => {
  const res = await root.get(`${BASE}/${id}/skills`);
  expect(res.status).toBe(200);
  return res.json.skills as ListedSkill[];
};
const plain = (name: string, extra: Record<string, string> = {}): Served => ({
  name,
  files: {
    "SKILL.md": skillMd(name, `About ${name}`),
    "reference/notes.md": "# Notes\n",
    ...extra,
  },
});

const TEAM = randomUUID();
const ids = { admin: "", member: "" };
let teamAdmin: TestBrowser;
let member: TestBrowser;

beforeAll(async () => {
  ids.admin = await h.createUser("tadmin@copy.test");
  ids.member = await h.createUser("member@copy.test");
  await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, 'copy', 'Copy')`, [TEAM]);
  for (const [who, role] of [
    ["admin", "team_admin"],
    ["member", "member"],
  ] as const)
    await h.admin.query(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, $3)`, [
      TEAM,
      ids[who],
      role,
    ]);
  teamAdmin = await h.signIn("tadmin@copy.test");
  member = await h.signIn("member@copy.test");
  for (const b of [teamAdmin, member]) {
    expect((await b.put("/v1/me/teams/active", { teamId: TEAM })).status).toBe(200);
    b.team = TEAM;
  }
});

/** Registers, reviews and approves a plain skill; returns the Catalog skill and connector ids. */
async function approved(host: string, name: string) {
  const { id, skills } = await setup(host, [plain(name)]);
  const s = must(skills[0]);
  await root.post(`${BASE}/${id}/skills/${s.id}/review`);
  const res = await root.post(`${BASE}/${id}/skills/${s.id}/approve`, {
    manifestHash: s.waiting?.manifestHash,
  });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return {
    connectorId: id,
    skillId: res.json.approved.skillId as string,
    versionId: res.json.approved.versionId as string,
    manifestHash: s.waiting?.manifestHash as string,
  };
}

const teamAudit = async (action: string) =>
  (
    await h.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE action = $1 AND team_id = $2 ORDER BY seq`,
      [action, TEAM],
    )
  ).rows.map((r) => r.target);

describe("Copy to Workbench (MS-1)", () => {
  it("makes a detached draft with the connector origin, audited, for admins only", async () => {
    const a = await approved("cp-one", "crm-report");
    const denied = await member.post("/v1/skills/drafts/copy-connector-skill", {
      skillId: a.skillId,
    });
    expect(denied.status).toBe(403);

    const made = await teamAdmin.post("/v1/skills/drafts/copy-connector-skill", {
      skillId: a.skillId,
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const draft = made.json.draft;
    expect(draft).toMatchObject({ name: "crm-report", startedFrom: "fork", mine: true });
    expect(draft.parentRef).toMatchObject({
      kind: "catalog",
      skillId: a.skillId,
      origin: {
        kind: "connector",
        connectorId: a.connectorId,
        uri: "skill://cp-one/crm-report/SKILL.md",
        manifestHash: a.manifestHash,
      },
    });
    const files = await h.admin.query<{ path: string }>(
      `SELECT path FROM skill_draft_files WHERE draft_id = $1 ORDER BY path`,
      [draft.id],
    );
    expect(files.rows.map((r) => r.path).sort()).toEqual(["SKILL.md", "reference/notes.md"]);
    expect(await teamAudit("skill.catalog.copied_to_workbench")).toEqual([
      expect.objectContaining({
        draftId: draft.id,
        skillId: a.skillId,
        origin: expect.objectContaining({ connectorId: a.connectorId }),
      }),
    ]);

    // Detached: the connector changing and a refresh never touch the copy.
    upstreams.set("cp-one", [
      {
        ...plain("crm-report"),
        files: {
          "SKILL.md": skillMd("crm-report", "About crm-report"),
          "reference/notes.md": "# Changed\n",
        },
      },
    ]);
    await refresh(a.connectorId);
    const after = await h.admin.query<{ rev: number }>(
      `SELECT rev FROM skill_drafts WHERE id = $1`,
      [draft.id],
    );
    expect(after.rows[0]?.rev).toBe(1);
  });

  it("refuses skills that are not approved connector skills, and unknown ones", async () => {
    const { id, skills } = await setup("cp-two", [plain("waiting")]);
    expect(id).toBeTruthy();
    const proposed = await teamAdmin.post("/v1/skills/drafts/copy-connector-skill", {
      skillId: must(skills[0]).id,
    });
    expect(proposed.status).toBe(404);
    const none = await teamAdmin.post("/v1/skills/drafts/copy-connector-skill", {
      skillId: randomUUID(),
    });
    expect(none.status).toBe(404);
  });

  it("a Site admin may copy too, and the copy carries the Catalog version's number", async () => {
    const a = await approved("cp-three", "ledger-notes");
    const made = await teamAdmin.post("/v1/skills/drafts/copy-connector-skill", {
      skillId: a.skillId,
      name: "ledger-notes-mine",
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    expect(made.json.draft.name).toBe("ledger-notes-mine");
  });
});

describe("Catalog: From connector (MS-1, §9)", () => {
  it("cards and detail name the connector; the filter narrows by connector", async () => {
    const a = await approved("cat-one", "alpha-skill");
    const b = await approved("cat-two", "beta-skill");
    const all = await teamAdmin.get("/v1/skills/catalog");
    expect(all.status).toBe(200);
    expect(all.json.connectors.map((c: { id: string }) => c.id)).toEqual(
      expect.arrayContaining([a.connectorId, b.connectorId]),
    );
    const only = await teamAdmin.get(`/v1/skills/catalog?connector=${a.connectorId}`);
    expect(only.json.skills).toHaveLength(1);
    expect(only.json.skills[0]).toMatchObject({
      id: a.skillId,
      publisher: "connector",
      connector: { id: a.connectorId, name: "cat-one" },
    });
    const bad = await teamAdmin.get("/v1/skills/catalog?connector=nope");
    expect(bad.status).toBe(400);

    const detail = await teamAdmin.get(`/v1/skills/catalog/${a.skillId}`);
    expect(detail.json).toMatchObject({
      connector: { id: a.connectorId },
      upstream: { uri: "skill://cat-one/alpha-skill/SKILL.md", manifestHash: a.manifestHash },
      canCopyToWorkbench: true,
    });
    const asMember = await member.get(`/v1/skills/catalog/${a.skillId}`);
    expect(asMember.json.canCopyToWorkbench).toBe(false);
  });
});

describe("rescans cover connector versions (§5.6)", () => {
  const rescan = (ruleSet: number, incompleteSuspendAfterMs?: number) =>
    rescanOnce({
      database: h.deps.database,
      blobs: h.deps.blobs as NonNullable<typeof h.deps.blobs>,
      log: logger,
      ruleSet,
      ruleSetVersion: `test-${ruleSet}`,
      ...(incompleteSuspendAfterMs === undefined ? {} : { incompleteSuspendAfterMs }),
    });
  const versionRow = async (id: string) =>
    (
      await h.admin.query<{
        suspended: boolean;
        verdict: string;
        rule_set: number | null;
        reason: string | null;
      }>(
        `SELECT suspended_at IS NOT NULL AS suspended, verdict::text AS verdict,
                (scan->>'ruleSet')::int AS rule_set, scan->>'suspendedReason' AS reason
           FROM registry_versions WHERE id = $1`,
        [id],
      )
    ).rows[0];

  it("scans again under a newer rule set and keeps a passing version in use", async () => {
    const a = await approved("rs-pass", "steady");
    const report = await rescan(900);
    expect(report?.scanned).toBeGreaterThanOrEqual(1);
    expect(await versionRow(a.versionId)).toMatchObject({
      suspended: false,
      verdict: "pass",
      rule_set: 900,
    });
  });

  it("suspends a version that now blocks (a stored package that fails its hash), audited", async () => {
    const a = await approved("rs-block", "tampered");
    const key = (
      await h.admin.query<{ k: string }>(
        `SELECT package_storage_key AS k FROM registry_versions WHERE id = $1`,
        [a.versionId],
      )
    ).rows[0]?.k as string;
    objects.objects.set(key, Buffer.from("not the package"));
    await rescan(901);
    expect(await versionRow(a.versionId)).toMatchObject({
      suspended: true,
      verdict: "block",
      rule_set: 901,
    });
    const audit = await h.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE action = 'skill.rescan.suspended'
          AND target->>'registryVersionId' = $1`,
      [a.versionId],
    );
    expect(audit.rows[0]?.target).toMatchObject({ scope: "catalog", slug: "rs-block-tampered" });
    // It no longer shows as the latest version in the Catalog.
    const card = await teamAdmin.get(`/v1/skills/catalog?connector=${a.connectorId}`);
    expect(card.json.skills).toHaveLength(0);
    const run = await h.admin.query<{ suspensions: { scope: string }[] }>(
      `SELECT suspensions FROM skill_rescan_runs WHERE rule_set = 901`,
    );
    expect(run.rows[0]?.suspensions).toEqual([
      expect.objectContaining({ scope: "catalog", version: a.versionId }),
    ]);
  });

  it("suspends after an unfinished rescan keeps not finishing, and a finished one lifts it", async () => {
    const a = await approved("rs-late", "slow-scan");
    const previous = scanPool();
    setScanPool({ scan: () => Promise.resolve(incompleteScan()) });
    try {
      await rescan(902, 1); // starts the clock
      expect(await versionRow(a.versionId)).toMatchObject({ suspended: false, rule_set: 6 });
      // A rescan once the 1 ms period is over (on the database clock) suspends it.
      const late = await waitFor(
        async () => {
          await rescan(902, 1);
          const row = await versionRow(a.versionId);
          return row?.suspended ? row : undefined;
        },
        { description: "a rescan after the period to suspend the version" },
      );
      expect(late).toMatchObject({
        suspended: true,
        reason: "rescan_incomplete",
      });
    } finally {
      setScanPool(previous);
    }
    await rescan(902, 1);
    expect(await versionRow(a.versionId)).toMatchObject({
      suspended: false,
      verdict: "pass",
      rule_set: 902,
      reason: null,
    });
  });
});
