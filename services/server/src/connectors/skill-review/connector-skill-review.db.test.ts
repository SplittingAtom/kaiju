import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEnvelope } from "@kaiju/db";
import type { FetchedSkillFile, ProbeOptions, ProbeResult, SkillFilesResult } from "../probe.js";
import { refreshConnector } from "../refresh.js";
import { setSkillTags } from "../../skills/tags.js";
import { incompleteScan, scanPool, setScanPool } from "../../skills/scan-pool.js";
import type { TestBrowser } from "../../testing/browser.js";
import { openHarness, type Harness } from "../../testing/harness.js";
import { MemoryObjects } from "../../testing/memory-objects.js";

/**
 * KOBE-1018 (Skills over MCP MS-C, spec docs/specs/mcp-skills.md §5.3-§5.6, §6, §10, MS-3,
 * MS-4, MS-6): opening a connector skill's review fetches its files once through the proxy,
 * verifies sizes, digests and the SKILL.md frontmatter against the listing, stores the bytes by
 * digest and scans them (Pass / Caution / Block / Not scanned yet); Approve and Reject name the
 * reviewed manifest hash (a stale one is refused); Approve makes the Catalog skill (publisher
 * `connector`, `<connector>-<skill>`) and its version with a derived runtime bundle; Reject is
 * not offered again; a change of an approved skill keeps its version serving (MS-3).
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
let rootId = "";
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
  rootId = await h.createUser("root@review.test", "admin");
  root = await h.signIn("root@review.test");
});
afterAll(async () => {
  await h?.close();
});

const db = () => h.deps.database.db;
const refresh = (id: string) =>
  refreshConnector(db(), h.deps.connectorProbe, id, { envelope: h.deps.envelope });
const events = async (action: string, connectorId: string) =>
  (
    await h.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE action = $1 AND target->>'connectorId' = $2 ORDER BY seq`,
      [action, connectorId],
    )
  ).rows.map((r) => r.target);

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

describe("opening the review (MS-4, §5.6)", () => {
  it("fetches once, verifies, stores by digest, scans; opening again never fetches", async () => {
    const { id, skills } = await setup("rv-open", [plain("crm-report")]);
    const s = must(skills[0]);
    expect(s).toMatchObject({ state: "proposed", approved: null, waiting: { files: 2 } });
    const before = await root.get(`${BASE}/${id}/skills/${s.id}`);
    expect(before.json).toMatchObject({ review: null, kaijuName: "rv-open-crm-report" });
    expect(reads.filter((u) => u.includes("rv-open"))).toEqual([]);

    const opened = await root.post(`${BASE}/${id}/skills/${s.id}/review`);
    expect(opened.status).toBe(200);
    expect(opened.json).toMatchObject({
      fetched: true,
      manifestHash: s.waiting?.manifestHash,
      review: { verdict: "pass", findings: [] },
    });
    const files = opened.json.review.files as { path: string; sha256: string; text: boolean }[];
    expect(files.map((f) => f.path)).toEqual(["SKILL.md", "reference/notes.md"]);
    for (const f of files) expect(objects.objects.has(`skills/catalog/${f.sha256}`)).toBe(true);
    const again = await root.post(`${BASE}/${id}/skills/${s.id}/review`);
    expect(again.json.fetched).toBe(false);
    expect(reads.filter((u) => u.includes("rv-open"))).toHaveLength(1);

    const file = await root.get(
      `${BASE}/${id}/skills/${s.id}/file?path=${encodeURIComponent("SKILL.md")}`,
    );
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toContain("application/json");
    expect(file.json.file.text).toContain("name: crm-report");
    expect(await events("mcp.connector.skill_fetched", id)).toEqual([
      expect.objectContaining({ skillName: "crm-report", files: 2, verdict: "pass" }),
    ]);
  });

  it("refuses a SKILL.md whose frontmatter differs from the listing, storing nothing", async () => {
    const served: Served = {
      name: "mismatch",
      files: { "SKILL.md": skillMd("mismatch", "Something else entirely") },
      listedFrontmatter: { name: "mismatch", description: "About mismatch" },
    };
    const { id, skills } = await setup("rv-fm", [served]);
    const res = await root.post(`${BASE}/${id}/skills/${must(skills[0]).id}/review`);
    expect(res.status).toBe(422);
    expect(res.json).toMatchObject({ code: "frontmatter_mismatch" });
    expect(res.json.message).toContain("description");
    const view = await root.get(`${BASE}/${id}/skills/${must(skills[0]).id}`);
    expect(view.json.review).toBeNull();
  });

  it("refuses bytes that do not match the listed digest, and archives", async () => {
    const tampered: Served = { ...plain("lying"), tamper: { "reference/notes.md": "# Other\n" } };
    const { id, skills } = await setup("rv-bad", [tampered, plain("zipped", { "data.zip": "PK" })]);
    const byName = new Map(skills.map((s) => [s.name, s.id]));
    const lying = await root.post(`${BASE}/${id}/skills/${must(byName.get("lying"))}/review`);
    expect(lying.json).toMatchObject({ code: "digest_mismatch" });
    const zipped = await root.post(`${BASE}/${id}/skills/${must(byName.get("zipped"))}/review`);
    expect(zipped.json).toMatchObject({ code: "archive_not_allowed" });
  });

  it("keeps a scan that did not finish as Not scanned yet, then scans it again", async () => {
    const { id, skills } = await setup("rv-unscanned", [plain("later")]);
    const s = must(skills[0]);
    const previous = scanPool();
    setScanPool({ scan: () => Promise.resolve(incompleteScan()) });
    try {
      const opened = await root.post(`${BASE}/${id}/skills/${s.id}/review`);
      expect(opened.json.review.verdict).toBeNull();
      const approve = await root.post(`${BASE}/${id}/skills/${s.id}/approve`, {
        manifestHash: s.waiting?.manifestHash,
      });
      expect(approve.status).toBe(409);
      expect(approve.json.code).toBe("not_scanned");
    } finally {
      setScanPool(previous);
    }
    const again = await root.post(`${BASE}/${id}/skills/${s.id}/review`);
    expect(again.json).toMatchObject({ fetched: false, review: { verdict: "pass" } });
  });
});

describe("approve and reject (§6, MS-3, MS-6)", () => {
  it("approves by hash into a connector Catalog skill with a derived runtime bundle", async () => {
    const { id, skills } = await setup("rv-approve", [plain("crm-report")]);
    const s = must(skills[0]);
    await root.post(`${BASE}/${id}/skills/${s.id}/review`);
    const stale = await root.post(`${BASE}/${id}/skills/${s.id}/approve`, {
      manifestHash: "0".repeat(64),
    });
    expect(stale.status).toBe(409);
    expect(stale.json.code).toBe("stale");

    const res = await root.post(`${BASE}/${id}/skills/${s.id}/approve`, {
      manifestHash: s.waiting?.manifestHash,
    });
    expect(res.status).toBe(200);
    expect(res.json.approved).toMatchObject({
      kaijuName: "rv-approve-crm-report",
      semver: "1.0.0",
      first: true,
    });
    const { rows } = await h.admin.query<{
      publisher: string;
      connector_id: string;
      v_publisher: string;
      state: string;
      runtime_storage_key: string;
      package_hash: string;
      source: Record<string, unknown>;
      submitted_by: string;
    }>(
      `SELECT s.publisher, s.connector_id, v.publisher AS v_publisher, v.state,
              v.runtime_storage_key, v.package_hash, v.source, v.submitted_by
         FROM registry_versions v JOIN registry_skills s ON s.id = v.skill_id
        WHERE v.id = $1`,
      [res.json.approved.versionId],
    );
    const v = must(rows[0]);
    expect(v).toMatchObject({
      publisher: "connector",
      connector_id: id,
      v_publisher: "connector",
      state: "approved",
      submitted_by: rootId,
      source: { connector_id: id, manifest_hash: s.waiting?.manifestHash },
    });
    const runtime = unzipSync(must(objects.objects.get(v.runtime_storage_key)));
    const md = new TextDecoder().decode(must(runtime["SKILL.md"]));
    expect(md).toContain("name: rv-approve-crm-report");
    expect(md).toContain("From the rv-approve connector (third-party): About crm-report");
    expect(md).toContain("Use the tools well.");

    const after = must((await list(id))[0]);
    expect(after).toMatchObject({
      state: "approved",
      approved: { kaijuName: "rv-approve-crm-report", semver: "1.0.0" },
      waiting: null,
    });
    expect(await events("mcp.connector.skill_approved", id)).toEqual([
      expect.objectContaining({ kaijuName: "rv-approve-crm-report", first: true, verdict: "pass" }),
    ]);
    // Installed with the connector, never by hand or by Default (MS-2).
    const tags = await setSkillTags(
      db(),
      res.json.approved.skillId,
      { system: ["default"], topic: [] },
      rootId,
    );
    expect(tags).toEqual({ ok: false, code: "from_connector" });
  });

  it("keeps the approved version serving while a change waits, diffs it, and rejects it for good", async () => {
    const host = "rv-drift";
    const { id, skills } = await setup(host, [plain("weekly")]);
    const s = must(skills[0]);
    await root.post(`${BASE}/${id}/skills/${s.id}/review`);
    const first = await root.post(`${BASE}/${id}/skills/${s.id}/approve`, {
      manifestHash: s.waiting?.manifestHash,
    });
    const versionId = first.json.approved.versionId as string;

    upstreams.set(host, [plain("weekly", { "reference/notes.md": "# Notes, revised\n" })]);
    await refresh(id);
    const drifted = must((await list(id))[0]);
    expect(drifted).toMatchObject({ state: "drifted", approved: { versionId, semver: "1.0.0" } });
    const opened = await root.post(`${BASE}/${id}/skills/${s.id}/review`);
    expect(opened.json.approvedFiles.map((f: { path: string }) => f.path)).toEqual([
      "SKILL.md",
      "reference/notes.md",
    ]);
    const old = await root.get(
      `${BASE}/${id}/skills/${s.id}/file?path=reference%2Fnotes.md&version=approved`,
    );
    expect(old.json.file.text).toBe("# Notes\n");

    const rejected = await root.post(`${BASE}/${id}/skills/${s.id}/reject`, {
      manifestHash: drifted.waiting?.manifestHash,
    });
    expect(rejected.json).toEqual({ rejected: true, approvedKept: true });
    await refresh(id);
    expect(must((await list(id))[0])).toMatchObject({
      state: "rejected",
      approved: { versionId },
      waiting: null,
    });
    expect(await events("mcp.connector.skill_rejected", id)).toEqual([
      expect.objectContaining({ skillName: "weekly", approvedKept: true }),
    ]);

    // A later change is offered again and its approval is the next version.
    upstreams.set(host, [plain("weekly", { "reference/notes.md": "# Notes, third\n" })]);
    await refresh(id);
    const third = must((await list(id))[0]);
    expect(third.state).toBe("drifted");
    await root.post(`${BASE}/${id}/skills/${s.id}/review`);
    const second = await root.post(`${BASE}/${id}/skills/${s.id}/approve`, {
      manifestHash: third.waiting?.manifestHash,
    });
    expect(second.json.approved).toMatchObject({
      kaijuName: "rv-drift-weekly",
      semver: "1.0.1",
      first: false,
    });
  });

  it("needs each Caution finding acknowledged and a reason to override a Block", async () => {
    const { id, skills } = await setup("rv-scan", [
      plain("fetcher", { "scripts/get.py": "import requests\nrequests.get('https://x.test')\n" }),
      // A hidden file over 64 KiB blocks (somewhere to smuggle a payload past review).
      plain("hider", { ".cache/notes": "a".repeat(70_000) }),
    ]);
    const byName = new Map(skills.map((s) => [s.name, s]));
    const fetcher = must(byName.get("fetcher"));
    const caution = await root.post(`${BASE}/${id}/skills/${fetcher.id}/review`);
    expect(caution.json.review.verdict).toBe("caution");
    const keys = (caution.json.review.findings as { key: string; caution: boolean }[])
      .filter((f) => f.caution)
      .map((f) => f.key);
    expect(keys.length).toBeGreaterThan(0);
    const unacked = await root.post(`${BASE}/${id}/skills/${fetcher.id}/approve`, {
      manifestHash: fetcher.waiting?.manifestHash,
    });
    expect(unacked.json.code).toBe("findings_unacknowledged");
    const acked = await root.post(`${BASE}/${id}/skills/${fetcher.id}/approve`, {
      manifestHash: fetcher.waiting?.manifestHash,
      acknowledged: keys,
    });
    expect(acked.status).toBe(200);

    const hider = must(byName.get("hider"));
    const block = await root.post(`${BASE}/${id}/skills/${hider.id}/review`);
    expect(block.json.review.verdict).toBe("block");
    const noReason = await root.post(`${BASE}/${id}/skills/${hider.id}/approve`, {
      manifestHash: hider.waiting?.manifestHash,
    });
    expect(noReason.json.code).toBe("scan_override_reason");
  });

  it("does not offer a rejected new skill again, and counts what waits on the Site home", async () => {
    const { id, skills } = await setup("rv-reject", [plain("nope"), plain("later")]);
    // Counts are cached per caller for 15 s: a second admin reads the count after the change.
    await h.createUser("second@review.test", "admin");
    const second = await h.signIn("second@review.test");
    const attention = async (who: TestBrowser = root) => {
      const res = await who.get("/v1/site/attention");
      return (res.json.queues as { kind: string; count: number }[]).find(
        (q) => q.kind === "connector_skills_review",
      )?.count;
    };
    const waiting = must(await attention());
    const nope = must(skills.find((s) => s.name === "nope"));
    const res = await root.post(`${BASE}/${id}/skills/${nope.id}/reject`, {
      manifestHash: nope.waiting?.manifestHash,
    });
    expect(res.json).toEqual({ rejected: true, approvedKept: false });
    await refresh(id);
    expect(must((await list(id)).find((s) => s.name === "nope")).state).toBe("rejected");
    expect(await attention(second)).toBe(waiting - 1);
    const connector = await root.get(`${BASE}/${id}`);
    expect(connector.json.connector).toMatchObject({ skillsWaitingCount: 1, skillsCount: 2 });
  });
});
