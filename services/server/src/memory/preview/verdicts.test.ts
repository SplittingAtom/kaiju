import { describe, expect, it } from "vitest";
import type {
  RunSemanticMemory,
  RunSemanticMemoryItem,
  SemanticMemoryScope,
} from "@kaiju/protocol";
import { semanticContextText } from "@kaiju/sandbox-agent/semantic-context";
import { applyPlacement } from "../items/placement.js";
import { memoryScore, rankVectors, selectRunMemory, type Candidate } from "../items/select.js";
import {
  buildVerdicts,
  eligibilityOf,
  itemBytes,
  renderedItems,
  scoreOf,
  type DeliveredSet,
} from "./verdicts.js";

/** KOBE-956: the preview's verdicts and score parts, without the database. */
let n = 0;
const uuid = (k: number) => `00000000-0000-4000-8000-${String(k).padStart(12, "0")}`;

function item(
  scope: SemanticMemoryScope,
  opts: { pinned?: boolean; policy?: boolean; bytes?: number; kind?: "fact" | "preference" } = {},
): RunSemanticMemoryItem {
  const id = ++n;
  return {
    id: uuid(id),
    version: 1,
    scope,
    kind: opts.kind ?? (scope === "portable" ? "preference" : "fact"),
    statement: `s${id} `.padEnd(opts.bytes ?? 40, "x"),
    policy: opts.policy ?? false,
    pinned: opts.pinned ?? false,
    provenance: { actor_kind: "user", as_of: null, saved_on: "2026-11-01" },
  };
}

const cand = (i: RunSemanticMemoryItem, over: Partial<Candidate> = {}): Candidate => ({
  item: i,
  matched: true,
  textRank: 0.1,
  trigram: 0.2,
  ageDays: 18,
  sticky: false,
  ...over,
});

function delivered(
  policy: RunSemanticMemoryItem[],
  team: Candidate[],
  budgetBytes: number,
  placement: DeliveredSet["placement"] = "latest_user_keep",
  dropped = 0,
): DeliveredSet {
  const selected = selectRunMemory({ policy, lanes: { team }, budgetBytes });
  const sent = applyPlacement(selected, placement, { budgetBytes });
  return { policy, candidates: { team }, selected, sent, dropped, placement, budgetBytes };
}

const base = {
  withheld: [],
  policyOff: [],
  inactive: [],
  matched: new Map(),
  setting: "all" as const,
};

describe("preview verdicts (KOBE-956)", () => {
  it("score parts are the selector's own and add up to memoryScore", () => {
    const [c] = rankVectors({
      user: [
        cand(item("user", { kind: "preference" }), { sticky: true, vector: 0.8 }),
        cand(item("user"), { vector: 0.85 }),
      ],
    }).user as Candidate[];
    const s = scoreOf(c as Candidate, "user");
    expect(s.preferenceBonus).toBe(0.5);
    expect(s.stickyBonus).toBe(0.2);
    expect(s.vector).toMatchObject({ similarity: 0.8, best: 0.85, rank: 1 });
    expect(s.vector?.score).toBeCloseTo(0.5);
    const sum =
      s.textRank +
      s.trigramWeighted +
      s.recencyWeighted +
      (s.vector?.weighted ?? 0) +
      s.preferenceBonus +
      s.stickyBonus;
    expect(s.total).toBeCloseTo(sum);
    expect(s.total).toBe(memoryScore(c as Candidate, "user"));
    expect(s.recency).toBeCloseTo(0.9);
  });

  it("eligibility names every reason", () => {
    expect(eligibilityOf(cand(item("team", { pinned: true }), { matched: false }), "team")).toEqual(
      ["pinned"],
    );
    expect(eligibilityOf(cand(item("team")), "team")).toEqual(["keyword"]);
    expect(eligibilityOf(cand(item("portable"), { matched: false }), "portable")).toEqual([
      "preference",
    ]);
    const near = rankVectors({ team: [cand(item("team"), { matched: false, vector: 0.7 })] });
    expect(eligibilityOf((near.team as Candidate[])[0] as Candidate, "team")).toEqual(["meaning"]);
    expect(eligibilityOf(cand(item("team"), { matched: false }), "team")).toEqual([]);
  });

  it("picked, not eligible, did not fit and Policy, in delivery order with bytes", () => {
    const policy = [item("site", { policy: true })];
    const pinned = cand(item("team", { pinned: true }), { matched: false });
    const best = cand(item("team", { bytes: 1500 }), { textRank: 0.9 });
    const big = cand(item("team", { bytes: 2500 }), { textRank: 0.5 });
    const none = cand(item("team"), { matched: false });
    const d = delivered(policy, [pinned, best, big, none], 4096);
    const { candidates, picked } = buildVerdicts({ ...base, delivered: d });
    const verdict = (i: RunSemanticMemoryItem) => candidates.find((c) => c.item.id === i.id);
    expect(verdict(policy[0] as RunSemanticMemoryItem)).toMatchObject({
      verdict: "picked",
      layer: "policy",
    });
    expect(verdict(pinned.item)?.verdict).toBe("picked");
    expect(verdict(best.item)?.verdict).toBe("picked");
    expect(verdict(big.item)).toMatchObject({ verdict: "did_not_fit", eligibleBy: ["keyword"] });
    expect(verdict(none.item)).toMatchObject({ verdict: "not_eligible", eligibleBy: [] });
    expect(verdict(none.item)?.reason).toMatch(/^Not eligible/);
    expect(picked.map((p) => p.item.id)).toEqual(d.sent.items.map((i) => i.id));
    expect(picked[2]?.bytes).toBe(itemBytes(best.item));
  });

  it("tool only placement and the sandbox cap have their own verdicts", () => {
    const pick = cand(item("team"));
    const tool = buildVerdicts({ ...base, delivered: delivered([], [pick], 8192, "tool_only") });
    expect(tool.candidates[0]?.verdict).toBe("placement");
    expect(tool.picked).toEqual([]);
    const a = cand(item("team"), { textRank: 0.9 });
    const b = cand(item("team"), { textRank: 0.1 });
    const capped = buildVerdicts({ ...base, delivered: delivered([], [a, b], 8192, "system", 1) });
    const dropped = capped.candidates.filter((c) => c.verdict === "sandbox_cap");
    expect(dropped).toHaveLength(1);
    expect(capped.picked).toHaveLength(1);
  });

  it("withheld lanes, Policy switched off and inactive items say why", () => {
    const d = delivered([], [], 8192);
    const off = cand(item("site"));
    const agent = cand(item("user"));
    const policy = item("site", { policy: true });
    const archived = item("team");
    const superseded = item("team");
    const { candidates } = buildVerdicts({
      ...base,
      delivered: d,
      setting: "notes_only",
      withheld: [
        { lane: "site", candidates: [off], verdict: "lane_off" },
        { lane: "user", candidates: [agent], verdict: "agent_setting" },
      ],
      policyOff: [policy],
      inactive: [
        { item: archived, layer: "team", status: "archived" },
        { item: superseded, layer: "team", status: "superseded" },
      ],
      matched: new Map([[archived.id, ["zebra"]]]),
    });
    expect(candidates.map((c) => [c.verdict, c.layer])).toEqual([
      ["lane_off", "policy"],
      ["lane_off", "site"],
      ["agent_setting", "user"],
      ["archived", "team"],
      ["superseded", "team"],
    ]);
    expect(candidates[1]?.reason).toBe("Site memories are switched off for this Workspace.");
    expect(candidates[2]?.reason).toMatch(/notes only/);
    expect(candidates[3]?.matchedWords).toEqual(["zebra"]);
  });

  it("renderedItems drops from the end as the sandbox renderer does, never Policy", () => {
    const sent: RunSemanticMemory = {
      items: [item("site", { policy: true }), item("team"), item("team")],
      omitted_count: 0,
    };
    expect(renderedItems(sent, 1).map((i) => i.id)).toEqual(
      sent.items.slice(0, 2).map((i) => i.id),
    );
    expect(renderedItems(sent, 5).map((i) => i.id)).toEqual([sent.items[0]?.id]);
    // The renderer itself, on a schema-valid payload, drops nothing.
    expect(semanticContextText(sent, "n", { recall: true }).dropped).toBe(0);
  });
});
