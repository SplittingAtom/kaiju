import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withTestLoopback } from "@kaiju/address-policy/testing";
import { createInternalApp } from "./app.js";
import type { UpstreamPolicy } from "./config.js";
import { MAX_SKILL_PAGES, MAX_SKILLS_LISTED } from "./skills.js";
import { SKILL_MAX_FILES, SKILL_MD_MAX_BYTES } from "./skills-entry.js";
import { FakeUpstream } from "./testing/fake-upstream.js";
import {
  digestOf,
  FakeSkillsUpstream,
  fakeSkill,
  SKILLS_EXTENSION,
} from "./testing/fake-skills-upstream.js";
import { createUpstreamClient, type UpstreamClient } from "./upstream.js";

/**
 * KOBE-1016 (MS-A, spec docs/specs/mcp-skills.md §7, §8, §14 "Proxy"): the skills probe option and
 * `/internal/v1/skill-files` against a scripted modern upstream. Tests named `sep-2640-host-*`
 * follow the extension's client conformance checks (conformance `src/seps/sep-2640.yaml`).
 */
const KEY = "k".repeat(40);
const CONNECTOR = "11111111-1111-4111-8111-111111111111";
const LEGACY_CONNECTOR = "22222222-2222-4222-8222-222222222222";
const fake = new FakeSkillsUpstream();
const legacy = new FakeUpstream();
let upstream: UpstreamClient;

const PDF = fakeSkill("pdf-processing", { "references/FORMS.md": "Supporting content.\n" });
const PDF_MD = "skill://pdf-processing/SKILL.md";
const PDF_FORMS = "skill://pdf-processing/references/FORMS.md";

beforeAll(async () => {
  await Promise.all([fake.start(), legacy.start()]);
  const policy: UpstreamPolicy = {
    allowInsecureHttp: true,
    allowedPorts: [Number(new URL(fake.url).port), Number(new URL(legacy.url).port)],
    allowedInternalCidrs: [],
    deniedCidrs: [],
  };
  upstream = createUpstreamClient({
    policy,
    maxResponseBytes: 4 * 1024 * 1024,
    addresses: withTestLoopback(),
    legacyVerdictTtlMs: 0,
  });
});
afterAll(async () => {
  await upstream.close();
  await Promise.all([fake.stop(), legacy.stop()]);
});
beforeEach(() => {
  fake.options = { skills: [PDF] };
  fake.received.length = 0;
  legacy.options = { tools: [] };
  legacy.received.length = 0;
});

const registered = (id: string) =>
  Promise.resolve(id === CONNECTOR ? fake.url : id === LEGACY_CONNECTOR ? legacy.url : undefined);
const deps = {
  internalKey: KEY,
  get upstream() {
    return upstream;
  },
  timeoutMs: 10_000,
  registeredUrl: registered,
};
const app = () =>
  createInternalApp({ ...deps, upstream, maxRequestBytes: 4096 }, undefined, {
    ...deps,
    upstream,
  });

async function post(path: string, body: unknown, auth = `Bearer ${KEY}`) {
  const res = await app().request(path, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: auth },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

const probe = (extra: Record<string, unknown> = {}, connector = CONNECTOR) =>
  post("/internal/v1/probe", {
    connector_id: connector,
    url: connector === CONNECTOR ? fake.url : legacy.url,
    ...extra,
  });
const skillFiles = (uri: string, files: string[], connector = CONNECTOR) =>
  post("/internal/v1/skill-files", {
    connector_id: connector,
    url: connector === CONNECTOR ? fake.url : legacy.url,
    uri,
    files,
  });

const capabilitiesOf = (params: Record<string, unknown>) =>
  (params._meta as Record<string, unknown> | undefined)?.[
    "io.modelcontextprotocol/clientCapabilities"
  ];

describe("probe with skills: true", () => {
  it("declares the extension and lists the skills after the tools, reading no file (sep-2640-host-no-prefetch)", async () => {
    const { json } = await probe({ skills: true });
    expect(json).toMatchObject({ ok: true, tools: [], skills: [PDF.entry] });
    expect(json.skills_skipped).toBeUndefined();
    expect(fake.methods()).toEqual(["server/discover", "tools/list", "skills/list"]);
    const list = fake.received[2];
    expect(capabilitiesOf(list?.params ?? {})).toEqual({ extensions: { [SKILLS_EXTENSION]: {} } });
    expect(list?.headers["mcp-method"]).toBe("skills/list");
    expect(fake.reads()).toEqual([]);
  });

  it("neither declares nor lists without the option", async () => {
    const { json } = await probe();
    expect(json).toMatchObject({ ok: true, tools: [] });
    expect(json.skills).toBeUndefined();
    expect(fake.methods()).toEqual(["server/discover", "tools/list"]);
    expect(capabilitiesOf(fake.received[1]?.params ?? {})).toEqual({});
  });

  it("does not call skills/list on a server that did not declare the extension", async () => {
    fake.options = { skills: [PDF], declare: false };
    const { json } = await probe({ skills: true });
    expect(json).toMatchObject({ ok: true, tools: [], skills_skipped: "not_declared" });
    expect(fake.methods()).not.toContain("skills/list");
  });

  it("has no skills on a legacy-era connector", async () => {
    const { json } = await probe({ skills: true }, LEGACY_CONNECTOR);
    expect(json).toMatchObject({ ok: true, skills_skipped: "legacy" });
    expect(legacy.received.map((r) => r.method)).not.toContain("skills/list");
  });

  it("follows the pages", async () => {
    const skills = ["a", "b", "c", "d", "e"].map((n) => fakeSkill(n));
    fake.options = { skills, pageSize: 2 };
    const { json } = await probe({ skills: true });
    expect(json.skills).toEqual(skills.map((s) => s.entry));
    expect(json.skills_truncated).toBeUndefined();
    expect(fake.methods().filter((m) => m === "skills/list")).toHaveLength(3);
  });

  it("stops after MAX_SKILL_PAGES pages and marks the listing truncated", async () => {
    fake.options = { skills: [PDF], pageSize: 1, endlessPages: true };
    const { json } = await probe({ skills: true });
    expect(json).toMatchObject({ ok: true, skills_truncated: true });
    expect(fake.methods().filter((m) => m === "skills/list")).toHaveLength(MAX_SKILL_PAGES);
  });

  it("keeps at most MAX_SKILLS_LISTED skills (MS-7)", async () => {
    const skills = Array.from({ length: MAX_SKILLS_LISTED + 5 }, (_, i) => fakeSkill(`s${i}`));
    fake.options = { skills, pageSize: 50 };
    const { json } = await probe({ skills: true });
    expect((json.skills as unknown[]).length).toBe(MAX_SKILLS_LISTED);
    expect(json.skills_truncated).toBe(true);
  });

  it("drops unknown keys and reports the entries it will not pass on, with why", async () => {
    const extra = { ...PDF.entry, icon: "x", _meta: { secret: 1 } };
    const big = fakeSkill("big");
    const resources = big.entry.resources as { uri: string; size: number; digest: string }[];
    const tooMany = fakeSkill("many");
    const manyFiles = Array.from({ length: SKILL_MAX_FILES + 1 }, (_, i) => ({
      uri: `skill://many/f${i}.md`,
      digest: digestOf(String(i)),
      size: 1,
    }));
    const outside = fakeSkill("outside");
    fake.options = {
      listEntries: [
        extra,
        { ...fakeSkill("dyn").entry, resources: "dynamic" },
        { ...tooMany.entry, resources: manyFiles },
        { ...big.entry, resources: [{ ...resources[0], size: SKILL_MD_MAX_BYTES + 1 }] },
        { ...fakeSkill("x").entry, frontmatter: { name: "y", description: "d" } },
        {
          ...outside.entry,
          resources: [
            ...(outside.entry.resources as unknown[]),
            { uri: "file:///etc/passwd", digest: digestOf("p"), size: 1 },
          ],
        },
        PDF.entry,
        { uri: "skill://nores/SKILL.md", frontmatter: { name: "nores", description: "d" } },
      ],
    };
    const { json } = await probe({ skills: true });
    expect(json.skills).toEqual([PDF.entry]);
    expect(json.skills_invalid).toEqual([
      { index: 1, reason: "dynamic", uri: "skill://dyn/SKILL.md", name: "dyn" },
      { index: 2, reason: "too_many_files", uri: "skill://many/SKILL.md", name: "many" },
      { index: 3, reason: "skill_md_too_large", uri: "skill://big/SKILL.md", name: "big" },
      { index: 4, reason: "name_mismatch", uri: "skill://x/SKILL.md", name: "y" },
      { index: 5, reason: "invalid", uri: "skill://outside/SKILL.md", name: "outside" },
      { index: 6, reason: "duplicate", uri: PDF_MD },
      { index: 7, reason: "invalid", uri: "skill://nores/SKILL.md", name: "nores" },
    ]);
  });

  it("refuses a frontmatter over 64 KiB", async () => {
    const entry = {
      ...PDF.entry,
      frontmatter: { ...(PDF.entry.frontmatter as object), x: "y".repeat(70_000) },
    };
    fake.options = { listEntries: [entry] };
    const { json } = await probe({ skills: true });
    expect(json.skills_invalid).toEqual([
      { index: 0, reason: "frontmatter_too_large", uri: PDF_MD, name: "pdf-processing" },
    ]);
  });

  it("keeps the tool probe when skills/list fails", async () => {
    fake.options = { skills: [PDF], errors: { "skills/list": -32603 } };
    const { json } = await probe({ skills: true });
    expect(json).toMatchObject({ ok: true, tools: [], skills_skipped: "rpc_error" });
  });
});

describe("POST /internal/v1/skill-files", () => {
  it("reads the listed files, checking each, with Mcp-Name set to the URI", async () => {
    const { status, json } = await skillFiles(PDF_MD, [PDF_MD, PDF_FORMS]);
    expect(status).toBe(200);
    expect(json).toMatchObject({ ok: true, skill: PDF.entry });
    const files = json.files as { uri: string; base64: string; digest: string; size: number }[];
    expect(files.map((f) => f.uri)).toEqual([PDF_MD, PDF_FORMS]);
    for (const f of files) {
      expect(Buffer.from(f.base64, "base64").equals(PDF.files.get(f.uri) as Buffer)).toBe(true);
      expect(f.digest).toBe(digestOf(PDF.files.get(f.uri) as Buffer));
    }
    expect(fake.methods()).toEqual([
      "server/discover",
      "skills/get",
      "resources/read",
      "resources/read",
    ]);
    const reads = fake.received.filter((r) => r.method === "resources/read");
    expect(reads.map((r) => r.headers["mcp-name"])).toEqual([PDF_MD, PDF_FORMS]);
    expect(reads.every((r) => r.headers["mcp-method"] === "resources/read")).toBe(true);
    expect(capabilitiesOf(reads[0]?.params ?? {})).toEqual({
      extensions: { [SKILLS_EXTENSION]: {} },
    });
  });

  it("reads base64 blobs as well", async () => {
    const bin = fakeSkill("bin", { "assets/x.bin": Buffer.from([0, 1, 2, 255]) });
    fake.options = { skills: [bin], blobs: true };
    const { json } = await skillFiles("skill://bin/SKILL.md", ["skill://bin/assets/x.bin"]);
    expect(json).toMatchObject({ ok: true });
    expect((json.files as { base64: string }[])[0]?.base64).toBe("AAEC/w==");
  });

  it("reads a file larger than the general response cap (MS-7 allows 16 MiB per skill)", async () => {
    const large = fakeSkill("large", { "data.txt": "x".repeat(5 * 1024 * 1024) });
    fake.options = { skills: [large] };
    const { json } = await skillFiles("skill://large/SKILL.md", ["skill://large/data.txt"]);
    expect(json).toMatchObject({ ok: true, files: [{ size: 5 * 1024 * 1024 }] });
  });

  it.each([
    ["an unlisted file", "skill://pdf-processing/references/OTHER.md"],
    ["another scheme", "file:///etc/passwd"],
    ["a .. path", "skill://pdf-processing/../other/SKILL.md"],
    ["another host", "skill://other/references/FORMS.md"],
  ])("refuses %s before reading anything", async (_, uri) => {
    const { json } = await skillFiles(PDF_MD, [PDF_MD, uri]);
    expect(json).toEqual({ ok: false, failure: "file_not_in_manifest", uri });
    expect(fake.reads()).toEqual([]);
  });

  it("refuses a manifest that names a file outside the skill", async () => {
    fake.options = {
      skills: [PDF],
      getEntry: {
        ...PDF.entry,
        resources: [
          ...(PDF.entry.resources as unknown[]),
          { uri: "skill://other/SKILL.md", digest: digestOf("x"), size: 1 },
        ],
      },
    };
    const { json } = await skillFiles(PDF_MD, ["skill://other/SKILL.md"]);
    expect(json).toEqual({ ok: false, failure: "skill_invalid" });
    expect(fake.reads()).toEqual([]);
  });

  it("sep-2640-host-verify-digest: a tampered file is refused and nothing is passed on", async () => {
    const tampered = Buffer.from("Supporting content!\n");
    fake.options = { skills: [PDF], tamper: new Map([[PDF_FORMS, tampered]]) };
    const { json } = await skillFiles(PDF_MD, [PDF_MD, PDF_FORMS]);
    expect(json).toEqual({ ok: false, failure: "skill_digest_mismatch", uri: PDF_FORMS });
  });

  it("sep-2640-host-size-mismatch-failure: a file of another size is refused", async () => {
    fake.options = {
      skills: [PDF],
      tamper: new Map([
        [PDF_MD, Buffer.concat([PDF.files.get(PDF_MD) as Buffer, Buffer.from("x")])],
      ]),
    };
    const { json } = await skillFiles(PDF_MD, [PDF_MD]);
    expect(json).toEqual({ ok: false, failure: "skill_size_mismatch", uri: PDF_MD });
  });

  it("answers skill_not_found for a URI skills/get does not know", async () => {
    const { json } = await skillFiles("skill://nope/SKILL.md", ["skill://nope/SKILL.md"]);
    expect(json).toEqual({ ok: false, failure: "skill_not_found" });
  });

  it("with no files only checks the skill with skills/get (KOBE-1017: is a missing skill gone?)", async () => {
    const { json } = await skillFiles(PDF_MD, []);
    expect(json).toEqual({ ok: true, skill: PDF.entry, files: [] });
    expect(fake.methods()).toEqual(["server/discover", "skills/get"]);
    fake.received.length = 0;
    const gone = await skillFiles("skill://nope/SKILL.md", []);
    expect(gone.json).toEqual({ ok: false, failure: "skill_not_found" });
    expect(fake.reads()).toEqual([]);
  });

  it("refuses dynamic and oversized skills before any read", async () => {
    fake.options = { skills: [PDF], getEntry: { ...PDF.entry, resources: "dynamic" } };
    expect((await skillFiles(PDF_MD, [PDF_MD])).json).toEqual({
      ok: false,
      failure: "skill_dynamic",
    });
    const resources = (PDF.entry.resources as { size: number }[]).map((r) => ({
      ...r,
      size: 9 * 1024 * 1024,
    }));
    fake.options = { skills: [PDF], getEntry: { ...PDF.entry, resources } };
    expect((await skillFiles(PDF_MD, [PDF_MD])).json).toEqual({
      ok: false,
      failure: "skill_too_large",
    });
    expect(fake.reads()).toEqual([]);
  });

  it("refuses a server that did not declare the extension, and a legacy one", async () => {
    fake.options = { skills: [PDF], declare: false };
    expect((await skillFiles(PDF_MD, [PDF_MD])).json).toEqual({
      ok: false,
      failure: "skills_not_supported",
    });
    expect(fake.methods()).toEqual(["server/discover"]);
    expect((await skillFiles(PDF_MD, [PDF_MD], LEGACY_CONNECTOR)).json).toEqual({
      ok: false,
      failure: "skills_not_supported",
    });
  });

  it("is the server's only: key, registered URL and body are checked", async () => {
    expect((await post("/internal/v1/skill-files", {}, "Bearer nope")).status).toBe(401);
    const other = await post("/internal/v1/skill-files", {
      connector_id: CONNECTOR,
      url: "http://127.0.0.1:1/mcp",
      uri: PDF_MD,
      files: [PDF_MD],
    });
    expect(other.status).toBe(403);
    const tooMany = Array.from({ length: SKILL_MAX_FILES + 1 }, (_, i) => `skill://a/${i}`);
    expect((await skillFiles(PDF_MD, tooMany)).status).toBe(400);
    expect(fake.received).toEqual([]);
  });
});

describe("tool calls", () => {
  it("never declare the skills extension", async () => {
    await upstream.callTool({
      url: fake.url,
      headers: {},
      tool: "echo",
      arguments: {},
      signal: AbortSignal.timeout(5_000),
    });
    const call = fake.received.find((r) => r.method === "tools/call");
    expect(capabilitiesOf(call?.params ?? {})).toEqual({});
  });
});
