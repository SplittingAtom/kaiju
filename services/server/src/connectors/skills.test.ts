import { checkConnectorSkill, type ConnectorSkillPin } from "@kaiju/db";
import { describe, expect, it } from "vitest";
import {
  MAX_GONE_CHECKS,
  applySkillDrift,
  declaresSkills,
  goneCandidates,
  liveSkills,
  type LiveSkills,
  type StoredSkill,
} from "./skills.js";

/** KOBE-1017 (MS-B, spec mcp-skills §5.5): the drift table of connector skills. */
const D = (c: string) => `sha256:${c.repeat(64)}`;
const uriOf = (name: string) => `skill://hub/${name}/SKILL.md`;
const entry = (name: string, digest = "a") => ({
  uri: uriOf(name),
  frontmatter: { name, description: `About ${name}` },
  resources: [{ uri: uriOf(name), digest: D(digest), size: 10 }],
});
const pin = (name: string, digest = "a"): ConnectorSkillPin => {
  const checked = checkConnectorSkill(entry(name, digest));
  if (!checked.ok) throw new Error(checked.reason);
  return checked.pin;
};
const stored = (name: string, over: Partial<StoredSkill> = {}, digest = "a"): StoredSkill => {
  const p = pin(name, digest);
  return {
    uri: p.uri,
    name,
    frontmatter: p.frontmatter,
    manifest: p.manifest,
    manifestHash: p.manifestHash,
    state: "proposed",
    approved: false,
    ...over,
  };
};
const listing = (pins: ConnectorSkillPin[], over: Partial<LiveSkills> = {}): LiveSkills => ({
  pins,
  declined: [],
  truncated: false,
  ...over,
});
const NONE = new Set<string>();

describe("declaresSkills", () => {
  const discover = (capabilities: Record<string, unknown>) => ({
    era: "modern" as const,
    version: "2026-07-28",
    discover: { capabilities },
  });
  it("needs the modern era, resources and the extension", () => {
    const ext = { "io.modelcontextprotocol/skills": {} };
    expect(declaresSkills(discover({ resources: {}, extensions: ext }))).toBe(true);
    expect(declaresSkills(discover({ extensions: ext }))).toBe(false);
    expect(declaresSkills(discover({ resources: {} }))).toBe(false);
    expect(declaresSkills({ era: "legacy", version: "2025-11-25" })).toBe(false);
    expect(declaresSkills({ era: "modern", version: "2026-07-28" })).toBe(false);
    expect(declaresSkills(undefined)).toBe(false);
  });
});

describe("liveSkills", () => {
  it("checks entries again, keeps the proxy's declines with a URI, drops duplicates", () => {
    const live = liveSkills({
      entries: [entry("a"), entry("a", "b"), { ...entry("b"), frontmatter: { name: "x" } }],
      invalid: [
        { index: 3, reason: "dynamic", uri: uriOf("dyn"), name: "dyn" },
        { index: 4, reason: "duplicate", uri: uriOf("a") },
        { index: 5, reason: "invalid" },
        { index: 6, reason: "something_new", uri: uriOf("odd") },
      ],
      truncated: false,
    });
    expect(live.pins.map((p) => p.name)).toEqual(["a"]);
    expect(live.declined).toEqual([
      { uri: uriOf("b"), name: "x", reason: "name_mismatch" },
      { uri: uriOf("dyn"), name: "dyn", reason: "dynamic" },
      { uri: uriOf("odd"), reason: "invalid" },
    ]);
  });
});

describe("applySkillDrift (§5.5)", () => {
  it("adds a new URI as proposed, never approved", () => {
    const drift = applySkillDrift([], listing([pin("a")]), NONE);
    expect(drift.writes).toMatchObject([{ uri: uriOf("a"), state: "proposed", proposed: null }]);
    expect(drift.added).toEqual(["a"]);
  });

  it("leaves the same manifest unchanged", () => {
    const drift = applySkillDrift([stored("a")], listing([pin("a")]), NONE);
    expect(drift.writes).toEqual([]);
    expect(drift.listed).toEqual([uriOf("a")]);
    expect([...drift.changed, ...drift.added, ...drift.removed]).toEqual([]);
  });

  it("drifts an approved skill, carrying the live entry; the approved pin stays (MS-3)", () => {
    const approved = stored("a", { state: "approved", approved: true });
    const drift = applySkillDrift([approved], listing([pin("a", "b")]), NONE);
    expect(drift.writes).toMatchObject([
      {
        state: "drifted",
        manifestHash: approved.manifestHash,
        proposed: { manifest_hash: pin("a", "b").manifestHash },
      },
    ]);
    expect(drift.changed).toEqual(["a"]);
    // The same live change again is no new event.
    const drifted = {
      ...approved,
      ...drift.writes[0],
      proposed: drift.writes[0]?.proposed ?? undefined,
    } as StoredSkill;
    expect(applySkillDrift([drifted], listing([pin("a", "b")]), NONE).writes).toEqual([]);
    // Changed back to the approved manifest: approved again, no event.
    const back = applySkillDrift([drifted], listing([pin("a")]), NONE);
    expect(back.writes).toMatchObject([{ state: "approved", proposed: null }]);
    expect([...back.changed, ...back.added]).toEqual([]);
  });

  it("replaces a never-approved skill's entry when it changes", () => {
    const drift = applySkillDrift([stored("a")], listing([pin("a", "b")]), NONE);
    expect(drift.writes).toMatchObject([
      { state: "proposed", manifestHash: pin("a", "b").manifestHash },
    ]);
    expect(drift.changed).toEqual(["a"]);
  });

  it("does not offer a rejected manifest again, but a change of it", () => {
    const rejected = stored("a", { state: "rejected" });
    expect(applySkillDrift([rejected], listing([pin("a")]), NONE).writes).toEqual([]);
    expect(applySkillDrift([rejected], listing([pin("a", "c")]), NONE).writes).toMatchObject([
      { state: "proposed" },
    ]);
  });

  it("keeps a rejected change of an approved skill rejected; its approved pin serves (KOBE-1018)", () => {
    const rejectedHash = pin("a", "b").manifestHash;
    const s = stored("a", { state: "rejected", approved: true, rejectedHash });
    expect(applySkillDrift([s], listing([pin("a", "b")]), NONE).writes).toEqual([]);
    // Back to the approved manifest: approved again.
    expect(applySkillDrift([s], listing([pin("a")]), NONE).writes).toMatchObject([
      { state: "approved", manifestHash: pin("a").manifestHash },
    ]);
    // Another change: offered (drifted), the approved pin kept.
    expect(applySkillDrift([s], listing([pin("a", "c")]), NONE).writes).toMatchObject([
      { state: "drifted", manifestHash: pin("a").manifestHash },
    ]);
    // A drifted skill whose live entry turns into the rejected one goes back to rejected.
    const drifted = stored("a", { state: "drifted", approved: true, rejectedHash });
    expect(applySkillDrift([drifted], listing([pin("a", "b")]), NONE).writes).toMatchObject([
      { state: "rejected", proposed: null },
    ]);
  });

  it("keeps a rejected new skill rejected when it comes back from gone (KOBE-1018)", () => {
    const rejectedHash = pin("a").manifestHash;
    const gone = stored("a", { state: "gone", rejectedHash });
    expect(applySkillDrift([gone], listing([pin("a")]), NONE).writes).toMatchObject([
      { state: "rejected", manifestHash: rejectedHash },
    ]);
  });

  it("declines what cannot be pinned, once per reason; an approved skill drifts instead", () => {
    const d = { uri: uriOf("a"), name: "a", reason: "dynamic" as const };
    const first = applySkillDrift([], listing([], { declined: [d] }), NONE);
    expect(first.writes).toMatchObject([
      { state: "declined", declinedReason: "dynamic", manifestHash: null },
    ]);
    expect(first.declined).toEqual([d]);
    expect(first.added).toEqual([]);
    const declined = stored("a", {
      state: "declined",
      declinedReason: "dynamic",
      manifestHash: null,
    });
    expect(applySkillDrift([declined], listing([], { declined: [d] }), NONE).writes).toEqual([]);
    const larger = applySkillDrift(
      [declined],
      listing([], { declined: [{ ...d, reason: "too_large" }] }),
      NONE,
    );
    expect(larger.declined).toHaveLength(1);
    // Pinnable again: offered for review.
    expect(applySkillDrift([declined], listing([pin("a")]), NONE)).toMatchObject({
      writes: [{ state: "proposed" }],
      added: ["a"],
    });
    const approved = stored("a", { state: "approved", approved: true });
    expect(applySkillDrift([approved], listing([], { declined: [d] }), NONE)).toMatchObject({
      writes: [{ state: "drifted", proposed: { declined: "dynamic" } }],
      changed: ["a"],
      declined: [d],
    });
  });

  it("marks a missing skill gone only when skills/get confirmed it", () => {
    const rows = [stored("a"), stored("b"), stored("c", { state: "gone" })];
    const kept = applySkillDrift(rows, listing([pin("a")]), NONE);
    expect(kept.writes).toEqual([]);
    expect(kept.removed).toEqual([]);
    const gone = applySkillDrift(rows, listing([pin("a")]), new Set([uriOf("b"), uriOf("c")]));
    expect(gone.writes).toMatchObject([{ uri: uriOf("b"), state: "gone" }]);
    expect(gone.removed).toEqual(["b"]);
  });

  it("never marks anything gone from a truncated listing (partial)", () => {
    const rows = [stored("a"), stored("b")];
    const live = listing([pin("a")], { truncated: true });
    expect(goneCandidates(rows, live)).toEqual([]);
    expect(applySkillDrift(rows, live, new Set([uriOf("b")])).writes).toEqual([]);
  });

  it("brings a gone skill back: approved if unchanged, else drifted or proposed", () => {
    const gone = stored("a", { state: "gone", approved: true });
    expect(applySkillDrift([gone], listing([pin("a")]), NONE)).toMatchObject({
      writes: [{ state: "approved" }],
      added: ["a"],
    });
    expect(applySkillDrift([gone], listing([pin("a", "b")]), NONE)).toMatchObject({
      writes: [{ state: "drifted" }],
      added: ["a"],
    });
    expect(
      applySkillDrift([stored("a", { state: "gone" })], listing([pin("a", "b")]), NONE),
    ).toMatchObject({ writes: [{ state: "proposed" }], added: ["a"] });
  });

  it("asks skills/get about at most MAX_GONE_CHECKS missing skills per pass", () => {
    const rows = Array.from({ length: MAX_GONE_CHECKS + 5 }, (_, i) => stored(`s${i}`));
    expect(goneCandidates(rows, listing([]))).toHaveLength(MAX_GONE_CHECKS);
    expect(goneCandidates([stored("a", { state: "gone" })], listing([]))).toEqual([]);
  });
});
