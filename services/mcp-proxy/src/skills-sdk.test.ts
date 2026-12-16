import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTestLoopback } from "@kaiju/address-policy/testing";
import { memorySkillFiles, SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import { inSkillDirectory } from "./skills-entry.js";
import { SdkUpstream } from "./testing/sdk-upstream.js";
import { createUpstreamClient, type UpstreamClient } from "./upstream.js";

/**
 * KOBE-1016: the proxy's skills client against a real SDK 2.5 server serving the SEP-2640
 * extension (paging, entries and digests as the SDK publishes them), plus the manifest path rule.
 */
const SKILL_MD = "---\nname: pdf-processing\ndescription: Work with PDFs.\n---\n\nBody.\n";
const server = new SdkUpstream("modern");
let client: UpstreamClient;

beforeAll(async () => {
  server.skills = await SkillsExtension.load(
    memorySkillFiles({
      "pdf-processing/SKILL.md": SKILL_MD,
      "pdf-processing/references/FORMS.md": "Forms.\n",
      "csv/SKILL.md": "---\nname: csv\ndescription: Work with CSV.\n---\n\nBody.\n",
    }),
    { pageSize: 1, onWarning: () => undefined },
  );
  await server.start();
  client = createUpstreamClient({
    policy: {
      allowInsecureHttp: true,
      allowedPorts: [Number(new URL(server.url).port)],
      allowedInternalCidrs: [],
      deniedCidrs: [],
    },
    maxResponseBytes: 1024 * 1024,
    addresses: withTestLoopback(),
    legacyVerdictTtlMs: 0,
  });
});
afterAll(async () => {
  await client.close();
  await server.stop();
});

const base = () => ({ url: server.url, headers: {}, signal: AbortSignal.timeout(5_000) });

describe("an SDK 2.5 skills server", () => {
  it("lists every page of its skills on the probe", async () => {
    const res = await client.listTools(base(), { skills: true });
    expect(res.ok).toBe(true);
    const skills = (res.ok ? res.result.skills : []) as { uri: string; resources: unknown[] }[];
    expect(skills.map((s) => s.uri).sort()).toEqual([
      "skill://csv/SKILL.md",
      "skill://pdf-processing/SKILL.md",
    ]);
    expect(server.methods().filter((m) => m === "skills/list")).toHaveLength(2);
    expect(server.methods()).not.toContain("resources/read");
  });

  it("reads a skill's files and checks them against the SDK's digests", async () => {
    const uri = "skill://pdf-processing/SKILL.md";
    const forms = "skill://pdf-processing/references/FORMS.md";
    const res = await client.readSkillFiles(base(), { uri, files: [uri, forms] });
    expect(res.ok).toBe(true);
    const files = res.ok ? res.files : [];
    expect(files.map((f) => Buffer.from(f.base64, "base64").toString("utf8"))).toEqual([
      SKILL_MD,
      "Forms.\n",
    ]);
    const reads = server.received.filter((r) => r.method === "resources/read");
    expect(reads.map((r) => r.headers["mcp-name"])).toEqual([uri, forms]);
  });
});

describe("inSkillDirectory", () => {
  const skill = "skill://acme/pdf/SKILL.md";
  it.each([
    ["skill://acme/pdf/SKILL.md", true],
    ["skill://acme/pdf/references/a.md", true],
    ["skill://acme/pdf/a%20b.md", true],
    ["skill://acme/pdf/../x/SKILL.md", false],
    ["skill://acme/pdf/%2e%2e/x.md", false],
    ["skill://acme/pdf/a%2fb.md", false],
    ["skill://acme/pdf//a.md", false],
    ["skill://acme/pdf/./a.md", false],
    ["skill://acme/pdf/a.md?x=1", false],
    ["skill://acme/pdfx/a.md", false],
    ["skill://other/pdf/a.md", false],
    ["file:///acme/pdf/a.md", false],
    ["skill://acme/pdf/", false],
    ["skill://acme/pdf/a b.md", false],
  ])("%s → %s", (uri, expected) => {
    expect(inSkillDirectory(skill, uri)).toBe(expected);
  });
});
