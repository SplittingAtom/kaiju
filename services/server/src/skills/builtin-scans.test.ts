import { unzipSync } from "fflate";
import { scanSkillBundle } from "@kaiju/skill-scanner";
import { describe, expect, it } from "vitest";
import { loadKaijuPackages } from "./kaiju-packages.js";

/**
 * Pins each builtin Kaiju skill's scan (verdict and finding rule ids), scanned exactly as the seed
 * does (the canonical zip's files). A scanner rule change that flips a builtin skill's verdict or
 * adds or drops a finding fails here, so it is seen and decided (KOBE-379 re-review). Update the
 * table deliberately, with the reason in the ticket's ledger. A version not listed (taken from the
 * KaijuSiteSkills repository, KOBE-1187) must not scan Block; add its line with the next update.
 */
const PINNED: Readonly<Record<string, { verdict: string; rules: readonly string[] }>> = {
  // KOBE-833: every built-in's next version under the new name (manifest kaiju.skill.yaml, text).
  // KOBE-1045: agent-creator 1.1.0 (one line of SKILL.md), still a clean scan.
  "agent-creator@1.1.0": { verdict: "pass", rules: [] },
  "charts@1.1.0": { verdict: "pass", rules: [] },
  // The review demo's planted fake Stripe key (scripts/sample.py); Caution since KOBE-379 H-2.
  "code-review@1.1.0": { verdict: "caution", rules: ["secret:stripe-key"] },
  "data-analysis@1.1.0": { verdict: "pass", rules: [] },
  "docx@1.1.0": { verdict: "pass", rules: [] },
  "kaiju-guide@1.1.0": { verdict: "pass", rules: [] },
  "pdf@1.1.0": { verdict: "pass", rules: [] },
  "skill-creator@1.4.0": {
    verdict: "caution",
    rules: ["network:node-http", "network:python-http", "network:socket"],
  },
  "xlsx@1.1.0": { verdict: "pass", rules: [] },
};

describe("builtin skill scans", () => {
  it("match the pinned verdicts and finding rules", async () => {
    const actual: Record<string, { verdict: string; rules: string[] }> = {};
    for (const p of await loadKaijuPackages()) {
      const entries = unzipSync(p.bundle.packageZip ?? p.bundle.zip);
      const scan = scanSkillBundle(
        Object.entries(entries).map(([path, bytes]) => ({ path, bytes })),
      );
      actual[`${p.name}@${p.semver}`] = {
        verdict: scan.verdict,
        rules: [...new Set(scan.findings.map((f) => `${f.category}:${f.rule}`))].sort(),
      };
    }
    const listed = Object.fromEntries(Object.entries(actual).filter(([v]) => v in PINNED));
    expect(listed).toEqual(Object.fromEntries(Object.entries(PINNED).filter(([v]) => v in actual)));
    for (const [version, scan] of Object.entries(actual))
      expect(scan.verdict, version).not.toBe("block");
  });
});
