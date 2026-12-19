import { createHash } from "node:crypto";
import { checkConnectorSkill, type ConnectorSkillPin } from "@kaiju/db";
import { describe, expect, it } from "vitest";
import {
  catalogSummary,
  connectorSkillSemver,
  kaijuNameBase,
  kaijuNameCandidates,
  runtimeDescription,
  runtimeSkillMd,
} from "./derive.js";
import { frontmatterDifferences, packagePath, verifyFetched } from "./files.js";
import { scanProblem } from "./decide.js";

/** KOBE-1018 (MS-C): naming, runtime derivation, fetch verification and the scan rules. */
const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const digest = (b: Uint8Array) => `sha256:${createHash("sha256").update(b).digest("hex")}`;
const ROOT = "skill://hub/crm-report/";

function served(files: Record<string, string>, frontmatter?: Record<string, unknown>) {
  const entry = {
    uri: `${ROOT}SKILL.md`,
    frontmatter: frontmatter ?? { name: "crm-report", description: "Build CRM reports" },
    resources: Object.entries(files).map(([p, v]) => ({
      uri: `${ROOT}${p}`,
      digest: digest(enc(v)),
      size: enc(v).length,
    })),
  };
  const checked = checkConnectorSkill(entry);
  if (!checked.ok) throw new Error(checked.reason);
  const fetched = Object.entries(files).map(([p, v]) => ({
    uri: `${ROOT}${p}`,
    digest: digest(enc(v)),
    size: enc(v).length,
    bytes: enc(v),
  }));
  return { entry, pin: checked.pin as ConnectorSkillPin, fetched };
}
const MD = "---\nname: crm-report\ndescription: Build CRM reports\n---\nBody\n";

describe("Kaiju names (MS-6)", () => {
  it("joins the connector and skill as slugs, never a Kaiju-reserved name", () => {
    expect(kaijuNameBase("HubSpot", "crm-report")).toBe("hubspot-crm-report");
    expect(kaijuNameBase("my_server", "Weekly Report")).toBe("my-server-weekly-report");
    expect(kaijuNameBase("kaiju_tools", "x")).toBe("mcp-kaiju-tools-x");
    expect(kaijuNameBase("a".repeat(40), "b".repeat(40))).toHaveLength(64);
    const names = [...kaijuNameCandidates("x".repeat(64), 3)];
    expect(names).toEqual(["x".repeat(64), `${"x".repeat(62)}-2`, `${"x".repeat(62)}-3`]);
  });
});

describe("runtime bundle (§5.4)", () => {
  it("renames SKILL.md and prefixes the description with the origin; keeps the rest", () => {
    const out = dec(
      runtimeSkillMd(
        enc("---\nname: crm-report\ndescription: Build CRM reports\nlicense: MIT\n---\nBody\n"),
        "hubspot-crm-report",
        "HubSpot",
      ) ?? new Uint8Array(),
    );
    expect(out).toContain("name: hubspot-crm-report");
    expect(out).toContain(
      'description: "From the HubSpot connector (third-party): Build CRM reports"',
    );
    expect(out).toContain("license: MIT");
    expect(out.endsWith("---\nBody\n")).toBe(true);
    expect(runtimeSkillMd(enc("no frontmatter"), "a", "b")).toBeUndefined();
  });

  it("keeps the description within Kaiju's limit", () => {
    expect(runtimeDescription("X", "d".repeat(2000))).toHaveLength(1024);
    expect(catalogSummary("X", "")).toBe("A skill from the X connector.");
  });

  it("numbers versions from metadata.version when it moves forward, else the next patch", () => {
    expect(connectorSkillSemver({}, null)).toBe("1.0.0");
    expect(connectorSkillSemver({ metadata: { version: "2.1.0" } }, null)).toBe("2.1.0");
    expect(connectorSkillSemver({ metadata: { version: "2.1.0" } }, "2.1.0")).toBe("2.1.1");
    expect(connectorSkillSemver({ metadata: { version: "3.0.0" } }, "2.1.0")).toBe("3.0.0");
    expect(connectorSkillSemver({ metadata: { version: "v3" } }, "1.0.4")).toBe("1.0.5");
  });
});

describe("fetch verification (§3 rule 1, §5.6)", () => {
  it("accepts the listed files with matching frontmatter, sorted by path", () => {
    const { entry, pin, fetched } = served({ "SKILL.md": MD, "a/b.md": "x" });
    const v = verifyFetched(pin, entry, fetched);
    expect(v.ok && v.files.map((f) => [f.path, f.text])).toEqual([
      ["SKILL.md", true],
      ["a/b.md", true],
    ]);
  });

  it("refuses a changed skill, missing or extra files, and wrong bytes", () => {
    const { entry, pin, fetched } = served({ "SKILL.md": MD, "a.md": "x" });
    const changed = served({ "SKILL.md": MD, "a.md": "y" });
    expect(verifyFetched(pin, changed.entry, fetched)).toMatchObject({ problem: "skill_changed" });
    expect(verifyFetched(pin, entry, fetched.slice(0, 1))).toMatchObject({
      problem: "file_missing",
    });
    const wrong = fetched.map((f) => (f.uri.endsWith("a.md") ? { ...f, bytes: enc("z") } : f));
    expect(verifyFetched(pin, entry, wrong)).toMatchObject({ problem: "digest_mismatch" });
  });

  it("refuses archives, unknown binaries and a frontmatter that differs from the listing", () => {
    const zip = served({ "SKILL.md": MD, "x.tgz": "x" });
    expect(verifyFetched(zip.pin, zip.entry, zip.fetched)).toMatchObject({
      problem: "archive_not_allowed",
    });
    const bin = served({ "SKILL.md": MD });
    const binEntry = {
      ...bin.entry,
      resources: [...bin.entry.resources, { uri: `${ROOT}blob.dat`, digest: "", size: 2 }],
    };
    const bytes = new Uint8Array([0xff, 0xfe]);
    binEntry.resources[1] = { uri: `${ROOT}blob.dat`, digest: digest(bytes), size: 2 };
    const pin = checkConnectorSkill(binEntry);
    if (!pin.ok) throw new Error("pin");
    const fetched = [
      ...bin.fetched,
      { uri: `${ROOT}blob.dat`, digest: digest(bytes), size: 2, bytes },
    ];
    expect(verifyFetched(pin.pin, binEntry, fetched)).toMatchObject({
      problem: "binary_not_allowed",
    });
    const fm = served({ "SKILL.md": MD }, { name: "crm-report", description: "Other" });
    expect(verifyFetched(fm.pin, fm.entry, fm.fetched)).toMatchObject({
      problem: "frontmatter_mismatch",
    });
  });

  it("compares frontmatter field by field and decodes paths", () => {
    expect(frontmatterDifferences({ a: 1, b: [1] }, { a: 1, b: [1] })).toEqual([]);
    expect(frontmatterDifferences({ a: 1, c: 2 }, { a: 2, b: 1 })).toEqual(["a", "b", "c"]);
    expect(packagePath(`${ROOT}SKILL.md`, `${ROOT}docs/a%20b.md`)).toBe("docs/a b.md");
    expect(packagePath(`${ROOT}SKILL.md`, "skill://other/x.md")).toBeUndefined();
  });
});

describe("scan rules (§5.6)", () => {
  const scan = (verdict: "pass" | "caution" | "block", findings: unknown[] = []) => ({
    verdict,
    scan: { findings },
  });
  const caution = { rule: "python-http", file: "a.py", line: 2, severity: "caution" };
  it("Pass approves; Caution needs every finding acknowledged; Block needs a reason", () => {
    expect(scanProblem(scan("pass"), { acknowledged: [] })).toBeNull();
    expect(scanProblem(scan("caution", [caution]), { acknowledged: [] })).toBe(
      "findings_unacknowledged",
    );
    expect(scanProblem(scan("caution", [caution]), { acknowledged: ["python-http@a.py:2"] })).toBe(
      null,
    );
    expect(scanProblem(scan("block"), { acknowledged: [] })).toBe("scan_override_reason");
    expect(scanProblem(scan("block"), { acknowledged: [], overrideReason: "vetted" })).toBeNull();
    expect(scanProblem({ verdict: null, scan: null }, { acknowledged: [] })).toBe("not_scanned");
  });
});
