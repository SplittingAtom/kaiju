import { describe, expect, it } from "vitest";
import {
  CONNECTOR_SKILL_MAX_FILES,
  checkConnectorSkill,
  connectorSkillManifestHash,
  parseProposedConnectorSkill,
  proposedFromPin,
} from "./skills.js";

/** KOBE-1017 (MS-B, spec mcp-skills §5.4): the pin of a listed connector skill and its hash. */
const D = (c: string) => `sha256:${c.repeat(64)}`;
const SKILL = "skill://hub/crm-report/SKILL.md";
const entry = (over: Record<string, unknown> = {}) => ({
  uri: SKILL,
  frontmatter: { name: "crm-report", description: "Reports" },
  resources: [
    { uri: "skill://hub/crm-report/scripts/run.py", digest: D("b"), size: 20 },
    { uri: SKILL, digest: D("a"), size: 10 },
  ],
  ...over,
});
const pinOf = (raw: unknown) => {
  const checked = checkConnectorSkill(raw);
  if (!checked.ok) throw new Error(checked.reason);
  return checked.pin;
};

describe("manifest hash", () => {
  const base = pinOf(entry());

  it("sorts the manifest and is independent of listing order", () => {
    expect(base.manifest.map((f) => f.uri)).toEqual([
      SKILL,
      "skill://hub/crm-report/scripts/run.py",
    ]);
    const reversed = pinOf(entry({ resources: [...entry().resources].reverse() }));
    expect(reversed.manifestHash).toBe(base.manifestHash);
    expect(base.manifestHash).toMatch(/^[0-9a-f]{64}$/);
    // Frontmatter key order is canonical too.
    const keys = pinOf(entry({ frontmatter: { description: "Reports", name: "crm-report" } }));
    expect(keys.manifestHash).toBe(base.manifestHash);
  });

  it("changes with any file digest, size, added or removed file, or frontmatter field", () => {
    const files = entry().resources;
    const variants = [
      entry({ resources: [{ ...files[0], digest: D("c") }, files[1]] }),
      entry({ resources: [{ ...files[0], size: 21 }, files[1]] }),
      entry({ resources: [files[1]] }),
      entry({
        resources: [...files, { uri: "skill://hub/crm-report/a.md", digest: D("d"), size: 1 }],
      }),
      entry({ frontmatter: { name: "crm-report", description: "Reports!" } }),
      entry({ frontmatter: { name: "crm-report", description: "Reports", version: "1.0.0" } }),
    ];
    const hashes = new Set(variants.map((v) => pinOf(v).manifestHash));
    expect(hashes.size).toBe(variants.length);
    expect(hashes.has(base.manifestHash)).toBe(false);
  });

  it("is the SHA-256 of the canonical {uri, frontmatter, resources}", () => {
    expect(connectorSkillManifestHash(SKILL, base.frontmatter, base.manifest)).toBe(
      base.manifestHash,
    );
  });
});

describe("checkConnectorSkill", () => {
  it("declines entries Kaiju cannot pin, with the reason", () => {
    const cases: [unknown, string][] = [
      [{ uri: "nope" }, "invalid"],
      [entry({ frontmatter: { description: "no name" } }), "invalid"],
      [entry({ frontmatter: { name: "other" } }), "name_mismatch"],
      [
        entry({ resources: [{ uri: "skill://hub/crm-report/x.md", digest: D("a"), size: 1 }] }),
        "invalid",
      ],
      [
        entry({
          resources: [
            { uri: SKILL, digest: D("a"), size: 1 },
            { uri: "skill://hub/crm-report/../secret", digest: D("a"), size: 1 },
          ],
        }),
        "invalid",
      ],
      [
        entry({
          resources: [
            { uri: SKILL, digest: D("a"), size: 1 },
            { uri: "skill://other/crm-report/x", digest: D("a"), size: 1 },
          ],
        }),
        "invalid",
      ],
      [entry({ resources: [{ uri: SKILL, digest: "md5:x", size: 1 }] }), "invalid"],
      [
        entry({ resources: [{ uri: SKILL, digest: D("a"), size: 2 * 1024 * 1024 }] }),
        "skill_md_too_large",
      ],
      [
        entry({
          resources: [
            { uri: SKILL, digest: D("a"), size: 1 },
            { uri: "skill://hub/crm-report/a", digest: D("a"), size: 9 * 1024 * 1024 },
            { uri: "skill://hub/crm-report/b", digest: D("a"), size: 9 * 1024 * 1024 },
          ],
        }),
        "too_large",
      ],
      [
        entry({
          resources: Array.from({ length: CONNECTOR_SKILL_MAX_FILES + 1 }, (_, i) => ({
            uri: `skill://hub/crm-report/f${i}`,
            digest: D("a"),
            size: 1,
          })),
        }),
        "too_many_files",
      ],
      [
        entry({ frontmatter: { name: "crm-report", big: "x".repeat(70_000) } }),
        "frontmatter_too_large",
      ],
    ];
    for (const [raw, reason] of cases) {
      expect(checkConnectorSkill(raw), reason).toMatchObject({ ok: false, reason });
    }
    expect(checkConnectorSkill(entry({ frontmatter: { name: "other" } }))).toMatchObject({
      uri: SKILL,
      name: "other",
    });
  });

  it("round-trips a pin through the stored proposal", () => {
    const pin = pinOf(entry());
    expect(parseProposedConnectorSkill(proposedFromPin(pin))).toEqual(proposedFromPin(pin));
    expect(parseProposedConnectorSkill({ declined: "dynamic" })).toEqual({ declined: "dynamic" });
    expect(parseProposedConnectorSkill({ declined: "nope" })).toBeUndefined();
  });
});
