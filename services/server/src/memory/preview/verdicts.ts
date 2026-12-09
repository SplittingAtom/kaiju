import {
  SEMANTIC_MEMORY_RENDER_ITEM_OVERHEAD_BYTES,
  type AgentMemorySetting,
  type RunSemanticMemory,
  type RunSemanticMemoryItem,
  type SemanticMemoryPlacement,
  type SemanticMemoryStatus,
} from "@kaiju/protocol";
import {
  LANE_FLOOR_BYTES,
  PREFERENCE_BASE,
  RECENCY_DAYS,
  RECENCY_WEIGHT,
  SELECT_LANES,
  STICKY_BONUS,
  TRIGRAM_WEIGHT,
  VECTOR_BAND,
  VECTOR_MAX_ELIGIBLE,
  VECTOR_WEIGHT,
  eligible,
  memoryScore,
  recency,
  vectorScore,
  type Candidate,
  type SelectLane,
} from "../items/select.js";
import type {
  PreviewCandidate,
  PreviewEligibility,
  PreviewLayer,
  PreviewPicked,
  PreviewScore,
} from "./types.js";

/**
 * The verdicts of the Memory Workbench preview (KOBE-956, §5.1), without the database: every
 * candidate the preview read, with why it is or is not in the block the agent gets. Pure.
 */

const personLane = (lane: SelectLane) => lane === "user" || lane === "portable";

/** The ranking's parts of one candidate in its lane (the same functions the selector uses). */
export function scoreOf(c: Candidate, lane: SelectLane): PreviewScore {
  const fresh = recency(c.ageDays);
  const vector =
    c.vector === undefined
      ? undefined
      : {
          similarity: c.vector,
          best: c.vectorBest ?? c.vector,
          rank: c.vectorRank ?? 0,
          score: vectorScore(c),
          weighted: VECTOR_WEIGHT * vectorScore(c),
        };
  return {
    textRank: c.textRank,
    trigram: c.trigram,
    trigramWeighted: TRIGRAM_WEIGHT * c.trigram,
    recency: fresh,
    recencyWeighted: RECENCY_WEIGHT * fresh,
    ...(vector ? { vector } : {}),
    preferenceBonus: c.item.kind === "preference" && personLane(lane) ? PREFERENCE_BASE : 0,
    stickyBonus: c.sticky ? STICKY_BONUS : 0,
    total: memoryScore(c, lane),
  };
}

/** Why `c` may count at all; empty: not eligible. */
export function eligibilityOf(c: Candidate, lane: SelectLane): PreviewEligibility[] {
  const out: PreviewEligibility[] = [];
  if (c.item.pinned) out.push("pinned");
  if (c.matched) out.push("keyword");
  // Near enough in meaning: eligible on the vector alone.
  const bare = { ...c, matched: false, item: { ...c.item, pinned: false, kind: "fact" as const } };
  if (eligible(bare, lane)) out.push("meaning");
  if (c.item.kind === "preference" && personLane(lane)) out.push("preference");
  return out;
}

const keyOf = (i: { readonly id: string; readonly scope: string; readonly policy: boolean }) =>
  `${i.policy ? "policy" : i.scope}:${i.id}`;

export const layerOf = (i: RunSemanticMemoryItem): PreviewLayer =>
  i.policy ? "policy" : (i.scope as SelectLane);

/** The items the sandbox renders: `sent` less the `dropped` last non-Policy ones (its cap). */
export function renderedItems(sent: RunSemanticMemory, dropped: number): RunSemanticMemoryItem[] {
  let items = [...sent.items];
  for (let n = 0; n < dropped; n++) {
    const last = items.findLastIndex((i) => !i.policy);
    if (last < 0) break;
    items = items.filter((_, i) => i !== last);
  }
  return items;
}

/** Rendered bytes of one item as the budget counts it (its fence is counted once per block). */
export const itemBytes = (i: RunSemanticMemoryItem) =>
  SEMANTIC_MEMORY_RENDER_ITEM_OVERHEAD_BYTES + Buffer.byteLength(i.statement, "utf8");

export interface DeliveredSet {
  /** Policy items read (Policy applies). */
  readonly policy: readonly RunSemanticMemoryItem[];
  /** Candidates of the lanes the run reads. */
  readonly candidates: Partial<Record<SelectLane, readonly Candidate[]>>;
  /** The selection, before placement. */
  readonly selected: RunSemanticMemory;
  /** The payload as sent (after placement). */
  readonly sent: RunSemanticMemory;
  /** Items the sandbox renderer left out (its size cap). */
  readonly dropped: number;
  readonly placement: SemanticMemoryPlacement;
  readonly budgetBytes: number;
}

export interface WithheldLane {
  readonly lane: SelectLane;
  readonly candidates: readonly Candidate[];
  readonly verdict: "lane_off" | "agent_setting";
}

export interface InactiveRow {
  readonly item: RunSemanticMemoryItem;
  readonly layer: PreviewLayer;
  readonly status: Exclude<SemanticMemoryStatus, "active">;
}

export interface VerdictInput {
  readonly delivered: DeliveredSet;
  readonly withheld: readonly WithheldLane[];
  /** Policy items read although Policy does not apply (the Site master switch is off). */
  readonly policyOff: readonly RunSemanticMemoryItem[];
  readonly inactive: readonly InactiveRow[];
  readonly matched: ReadonlyMap<string, readonly string[]>;
  readonly setting: AgentMemorySetting;
}

const kib = (bytes: number) => (bytes / 1024).toFixed(1);

const LANE_NAMES: Readonly<Record<PreviewLayer, string>> = {
  policy: "Site Policy",
  user: "Personal memories",
  portable: "Portable memories",
  team: "Workspace memories",
  site: "Site memories",
};

function pickedReason(i: RunSemanticMemoryItem, score: PreviewScore | undefined): string {
  if (i.policy) return "Picked: Site Policy reaches every run.";
  if (i.pinned) return "Picked: pinned, so it is sent whatever the message.";
  return score === undefined
    ? "Picked for this message."
    : `Picked for this message (score ${score.total.toFixed(2)}).`;
}

/** Every candidate with its verdict, and the picked list in delivery order with bytes. */
export function buildVerdicts(input: VerdictInput): {
  readonly candidates: PreviewCandidate[];
  readonly picked: PreviewPicked[];
} {
  const d = input.delivered;
  const rendered = renderedItems(d.sent, d.dropped);
  const renderedKeys = new Set(rendered.map(keyOf));
  const sentKeys = new Set(d.sent.items.map(keyOf));
  const selectedKeys = new Set(d.selected.items.map(keyOf));
  const words = (id: string) => input.matched.get(id) ?? [];
  const out: PreviewCandidate[] = [];

  const notPicked = (
    i: RunSemanticMemoryItem,
    isEligible: boolean,
  ): Pick<PreviewCandidate, "verdict" | "reason"> => {
    const key = keyOf(i);
    if (sentKeys.has(key))
      return {
        verdict: "sandbox_cap",
        reason: "Picked, but the sandbox left it out to stay within its size cap.",
      };
    if (selectedKeys.has(key) && d.placement === "tool_only")
      return {
        verdict: "placement",
        reason:
          "Picked, but the Site's placement (tool only) sends no per-message picks; the agent can recall it.",
      };
    if (!isEligible)
      return {
        verdict: "not_eligible",
        reason:
          "Not eligible: no word of the message matched it, it is not among the nearest in meaning, and it is not pinned.",
      };
    return {
      verdict: "did_not_fit",
      reason: `Eligible, but it did not fit the memory budget (${kib(d.budgetBytes)} KiB).`,
    };
  };

  for (const item of d.policy) {
    const verdict = renderedKeys.has(keyOf(item))
      ? { verdict: "picked" as const, reason: pickedReason(item, undefined) }
      : notPicked(item, true);
    out.push({
      item,
      layer: "policy",
      status: "active",
      ...verdict,
      eligibleBy: [],
      matchedWords: words(item.id),
    });
  }
  for (const lane of SELECT_LANES) {
    for (const c of d.candidates[lane] ?? []) {
      const score = scoreOf(c, lane);
      const eligibleBy = eligibilityOf(c, lane);
      const verdict = renderedKeys.has(keyOf(c.item))
        ? { verdict: "picked" as const, reason: pickedReason(c.item, score) }
        : notPicked(c.item, eligibleBy.length > 0);
      out.push({
        item: c.item,
        layer: lane,
        status: "active",
        ...verdict,
        score,
        eligibleBy,
        matchedWords: words(c.item.id),
      });
    }
  }
  for (const item of input.policyOff) {
    out.push({
      item,
      layer: "policy",
      status: "active",
      verdict: "lane_off",
      reason: "Site Policy is switched off on the Site (Memory is off).",
      eligibleBy: [],
      matchedWords: words(item.id),
    });
  }
  for (const w of input.withheld) {
    for (const c of w.candidates) {
      out.push({
        item: c.item,
        layer: w.lane,
        status: "active",
        verdict: w.verdict,
        reason:
          w.verdict === "lane_off"
            ? `${LANE_NAMES[w.lane]} are switched off for this Workspace.`
            : `The agent's Memory setting (${input.setting.replace("_", " ")}) gives it no memories except Site Policy.`,
        score: scoreOf(c, w.lane),
        eligibleBy: eligibilityOf(c, w.lane),
        matchedWords: words(c.item.id),
      });
    }
  }
  for (const r of input.inactive) {
    out.push({
      item: r.item,
      layer: r.layer,
      status: r.status,
      verdict: r.status,
      reason:
        r.status === "archived"
          ? "Archived: archived memories are never sent."
          : "Superseded by a newer memory: only the newer one can be sent.",
      eligibleBy: [],
      matchedWords: words(r.item.id),
    });
  }
  const picked = rendered.map((item) => ({ item, layer: layerOf(item), bytes: itemBytes(item) }));
  return { candidates: out, picked };
}

/** The ranking's constants, shown beside the scores (MW-12: shown, not editable). */
export const PREVIEW_WEIGHTS: Readonly<Record<string, number>> = {
  trigram: TRIGRAM_WEIGHT,
  recency: RECENCY_WEIGHT,
  recencyDays: RECENCY_DAYS,
  vector: VECTOR_WEIGHT,
  vectorBand: VECTOR_BAND,
  vectorMaxEligible: VECTOR_MAX_ELIGIBLE,
  preferenceBonus: PREFERENCE_BASE,
  stickyBonus: STICKY_BONUS,
  laneFloorBytes: LANE_FLOOR_BYTES,
};
