import type {
  AgentMemorySetting,
  MemoryScope,
  RunSemanticMemoryItem,
  SemanticMemoryPlacement,
  SemanticMemoryStatus,
} from "@kaiju/protocol";
import type { SelectLane } from "../items/select.js";

/**
 * The Memory Workbench preview's input and answer (KOBE-956; spec docs/specs/memory-workbench.md
 * §4 and §5.1). The engine only: routes and permissions (MW-13, MW-16) are KOBE-957.
 */

/**
 * Whose view (MW-7). `self`: the viewer's own full view, personal and portable layers included
 * (My memory). `all_members` and `member`: shared layers only (Policy, Workspace, Site; project
 * notes the subject may read); personal and portable memories and personal notes are never read,
 * only counted. `member` adds that member's project access.
 */
export type PreviewViewpoint =
  | { readonly kind: "self" }
  | { readonly kind: "all_members" }
  | { readonly kind: "member"; readonly userId: string };

export interface PreviewInput {
  readonly teamId: string;
  readonly viewpoint: PreviewViewpoint;
  /** The agent (its current version's Memory setting applies, MW-12); absent: no agent (`all`). */
  readonly agent?: { readonly scope: "team" | "site"; readonly id: string } | null;
  /** A new conversation in this project (its name joins the query, its notes are sent). */
  readonly projectId?: string | null;
  /**
   * Start from one of the viewer's own past messages (MW-9): a message run of a conversation the
   * viewer owns. Its thread's title, previous two user messages and sticky items as they are now.
   */
  readonly sourceRunId?: string | null;
  /** The prompt: the message the agent would get. */
  readonly prompt: string;
  /** For this preview only (MW-12), 4 to 16 KiB; absent: the Site's `context_budget_kib`. */
  readonly budgetKib?: number;
  /** Wait for the vector leg (up to the recall deadline) instead of the run's 45 ms (MW-D2). */
  readonly waitForVectors?: boolean;
}

/**
 * Why a memory is or is not in the block (§5.1). `hidden` is never on a candidate (hidden rows
 * are not read): it labels the counts in {@link PreviewResult.hidden}.
 */
export const PREVIEW_VERDICTS = [
  "picked",
  "not_eligible",
  "did_not_fit",
  "lane_off",
  "agent_setting",
  "archived",
  "superseded",
  "hidden",
  "sandbox_cap",
  "placement",
] as const;
export type PreviewVerdict = (typeof PREVIEW_VERDICTS)[number];

/** Where a candidate comes from: Site Policy or one of the four lanes. */
export type PreviewLayer = "policy" | SelectLane;

/** The ranking's parts (select.ts), each with its weight applied where one applies. */
export interface PreviewScore {
  /** `ts_rank_cd` against the query. */
  readonly textRank: number;
  /** Trigram similarity with the message, and × 0.3. */
  readonly trigram: number;
  readonly trigramWeighted: number;
  /** 1 saved today → 0 at 180 days, and × 0.1. */
  readonly recency: number;
  readonly recencyWeighted: number;
  /** Absent without the vector leg or without a vector of the Site model. */
  readonly vector?: {
    readonly similarity: number;
    /** The message's best similarity, across lanes. */
    readonly best: number;
    /** 0-based among the message's candidates. */
    readonly rank: number;
    /** 1 at the best, 0 at 0.1 below it; and × 2. */
    readonly score: number;
    readonly weighted: number;
  };
  /** +0.5 for a person-lane preference. */
  readonly preferenceBonus: number;
  /** +0.2 for an item the previous message's run got. */
  readonly stickyBonus: number;
  /** The selector's score (`memoryScore`). */
  readonly total: number;
}

/** Why a candidate may count at all (`eligible` in select.ts). */
export type PreviewEligibility = "pinned" | "keyword" | "meaning" | "preference";

export interface PreviewCandidate {
  readonly item: RunSemanticMemoryItem;
  readonly layer: PreviewLayer;
  readonly status: SemanticMemoryStatus;
  readonly verdict: Exclude<PreviewVerdict, "hidden">;
  /** One plain sentence. */
  readonly reason: string;
  /** Absent for Policy (taken whole, unranked) and inactive items. */
  readonly score?: PreviewScore;
  readonly eligibleBy: readonly PreviewEligibility[];
  /** Words of the query its statement matched (full text, English stemming). */
  readonly matchedWords: readonly string[];
}

export interface PreviewPicked {
  readonly item: RunSemanticMemoryItem;
  readonly layer: PreviewLayer;
  /** Rendered bytes of this item (statement plus its line), as the budget counts them. */
  readonly bytes: number;
}

/** Why the vector leg was or was not used (MW-D2). */
export type PreviewVectorStatus =
  | "used"
  | "not_needed"
  | "no_model"
  | "no_pgvector"
  | "over_time_budget"
  | "failed"
  /** Site layers only (MW-15): no Workspace pays for the prompt's embedding, so keywords only. */
  | "no_workspace";

export interface PreviewNotesFile {
  readonly scope: MemoryScope;
  readonly path: string;
  /** Sent with the run. */
  readonly sent: boolean;
  /** Why not, when not sent. */
  readonly reason?: string;
  readonly version: number;
  /** Lines in the file, and the line the 200-line cut falls after (null: no cut). */
  readonly lines: number;
  readonly cutAfterLine: number | null;
  /** The text as sent (cut). */
  readonly content: string;
}

export interface PreviewNotes {
  /** The agent gets Notes (`all`, `notes_only`). */
  readonly enabled: boolean;
  readonly files: readonly PreviewNotesFile[];
  /** Other note files: not sent, available to `recall` (MW-D3). */
  readonly topics: readonly { readonly scope: MemoryScope; readonly path: string }[];
}

export interface PreviewResult {
  /** `site_layers`: Site layers only, no Workspace (MW-15). */
  readonly viewpoint: PreviewViewpoint["kind"] | "site_layers";
  readonly query: {
    readonly text: string;
    readonly words: readonly string[];
    readonly sticky: number;
    readonly source: "fresh" | "message";
  };
  readonly agent: {
    readonly setting: AgentMemorySetting;
    readonly notes: boolean;
    readonly semantic: boolean;
    readonly policy: boolean;
  };
  readonly budget: {
    readonly bytes: number;
    readonly siteBytes: number;
    readonly overridden: boolean;
    /** Rendered bytes of the block as sent. */
    readonly used: number;
  };
  readonly placement: SemanticMemoryPlacement;
  /** Every candidate read, picked or not, each with its verdict. */
  readonly candidates: readonly PreviewCandidate[];
  /** What the agent gets, in delivery order. */
  readonly picked: readonly PreviewPicked[];
  /** Eligible items left out (the block's own count). */
  readonly omittedCount: number;
  /**
   * Picked items marked `held` (placement `stable_plus_delta`, KOBE-957): started from a message,
   * the thread's held set as that run gets it; in a fresh conversation (an epoch start) its own
   * picks. 0 under any other placement.
   */
  readonly heldCount: number;
  /** Eligible items per lane past the per-lane read (counted as did not fit, not listed). */
  readonly notRead: Partial<Record<SelectLane, number>>;
  /** Counted only, never read (MW-7); null in the viewer's own view. */
  readonly hidden: {
    readonly verdict: "hidden";
    readonly personalMemories: number;
    readonly portableMemories: number;
    readonly personalNotes: number;
  } | null;
  /** The block as the sandbox renders it (fence nonce replaced); null when nothing is sent. */
  readonly rendered: {
    readonly known: string;
    readonly held: string;
    readonly picks: string;
    readonly dropped: number;
  } | null;
  readonly notes: PreviewNotes;
  readonly vectors: { readonly status: PreviewVectorStatus; readonly waited: boolean };
  /** What `recall({ query: prompt })` would answer (MW-D1); null when the agent has no recall. */
  readonly recall:
    readonly { readonly item: RunSemanticMemoryItem; readonly layer: PreviewLayer }[] | null;
  /** The ranking's weights, shown, not editable (MW-12). */
  readonly weights: Readonly<Record<string, number>>;
}
