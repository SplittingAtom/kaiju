/**
 * The Memory Workbench over the shared API client (KOBE-958; API KOBE-957, spec
 * docs/specs/memory-workbench.md §4-§5): `POST …/workbench/preview` at the three places, one body,
 * the engine's `PreviewResult` as the answer (camelized by the client; it is camelCase already
 * apart from each item's provenance). The server decides who may preview what (MW-7, MW-13,
 * MW-16): the page only offers what its place allows.
 */
import { apiRequest, type ApiError, type ApiResult } from "../api/client";
import type { ItemKind, ItemScope } from "./items-api";

/** Where the Workbench is: My memory, the Workspace console or the Site console (§5.2). */
export type WorkbenchLevel = "me" | "team" | "site";

const PATHS: Readonly<Record<WorkbenchLevel, string>> = {
  me: "/v1/memory/workbench/preview",
  team: "/v1/team/memory/workbench/preview",
  site: "/v1/site/memory/workbench/preview",
};

/** The server's prompt cap (`PREVIEW_PROMPT_MAX_CHARS`). */
export const PROMPT_MAX_CHARS = 20_000;
/** The budget override's range (MW-12), in KiB. */
export const BUDGET_KIB_MIN = 4;
export const BUDGET_KIB_MAX = 16;

/** Whose view (MW-7): `self` in My memory; all members or one member in the consoles. */
export type Viewpoint =
  | { readonly kind: "self" }
  | { readonly kind: "all_members" }
  | { readonly kind: "member"; readonly userId: string };

export interface PreviewRequest {
  readonly prompt: string;
  readonly viewpoint?: Viewpoint;
  readonly agent?: { readonly scope: "team" | "site"; readonly id: string };
  readonly projectId?: string;
  /** Start from one of the viewer's own past messages (MW-9): its run id. */
  readonly sourceRunId?: string;
  readonly budgetKib?: number;
  readonly waitForVectors?: boolean;
  /** Site console: the Workspace to preview (one the viewer is a member of, MW-16). */
  readonly workspaceId?: string;
  /** Site console: Policy and Site memories only (MW-15). */
  readonly siteLayersOnly?: boolean;
}

/** The request body in the route's snake_case. */
export function previewBody(r: PreviewRequest): Record<string, unknown> {
  const vp = r.viewpoint;
  return {
    prompt: r.prompt,
    ...(vp === undefined
      ? {}
      : { viewpoint: vp.kind === "member" ? { kind: "member", user_id: vp.userId } : vp }),
    ...(r.agent ? { agent: r.agent } : {}),
    ...(r.projectId ? { project_id: r.projectId } : {}),
    ...(r.sourceRunId ? { source_run_id: r.sourceRunId } : {}),
    ...(r.budgetKib !== undefined ? { budget_kib: r.budgetKib } : {}),
    ...(r.waitForVectors ? { wait_for_vectors: true } : {}),
    ...(r.workspaceId ? { workspace_id: r.workspaceId } : {}),
    ...(r.siteLayersOnly ? { site_layers_only: true } : {}),
  };
}

// ----------------------------------------------------------------------------- the answer

export interface PreviewItem {
  readonly id: string;
  readonly version: number;
  readonly scope: ItemScope;
  readonly kind: ItemKind;
  readonly statement: string;
  readonly policy: boolean;
  readonly pinned: boolean;
  readonly held?: true;
  readonly provenance: {
    readonly actorKind: string;
    readonly asOf: string | null;
    readonly savedOn: string;
  };
}

export type PreviewLayer = "policy" | "user" | "portable" | "team" | "site";

export type Verdict =
  | "picked"
  | "not_eligible"
  | "did_not_fit"
  | "lane_off"
  | "agent_setting"
  | "archived"
  | "superseded"
  | "sandbox_cap"
  | "placement";

export interface PreviewScore {
  readonly textRank: number;
  readonly trigram: number;
  readonly trigramWeighted: number;
  readonly recency: number;
  readonly recencyWeighted: number;
  readonly vector?: {
    readonly similarity: number;
    readonly best: number;
    readonly rank: number;
    readonly score: number;
    readonly weighted: number;
  };
  readonly preferenceBonus: number;
  readonly stickyBonus: number;
  readonly total: number;
}

export type Eligibility = "pinned" | "keyword" | "meaning" | "preference";

export interface PreviewCandidate {
  readonly item: PreviewItem;
  readonly layer: PreviewLayer;
  readonly status: "active" | "archived" | "superseded";
  readonly verdict: Verdict;
  readonly reason: string;
  readonly score?: PreviewScore;
  readonly eligibleBy: readonly Eligibility[];
  readonly matchedWords: readonly string[];
}

export interface PreviewPicked {
  readonly item: PreviewItem;
  readonly layer: PreviewLayer;
  readonly bytes: number;
}

export type VectorStatus =
  | "used"
  | "not_needed"
  | "no_model"
  | "no_pgvector"
  | "over_time_budget"
  | "failed"
  | "no_workspace";

export interface PreviewNotesFile {
  readonly scope: "user" | "project";
  readonly path: string;
  readonly sent: boolean;
  readonly reason?: string;
  readonly version: number;
  readonly lines: number;
  readonly cutAfterLine: number | null;
  readonly content: string;
}

export interface PreviewResult {
  readonly viewpoint: "self" | "all_members" | "member" | "site_layers";
  readonly query: {
    readonly text: string;
    readonly words: readonly string[];
    readonly sticky: number;
    readonly source: "fresh" | "message";
  };
  readonly agent: {
    readonly setting: "all" | "notes_only" | "off";
    readonly notes: boolean;
    readonly semantic: boolean;
    readonly policy: boolean;
  };
  readonly budget: {
    readonly bytes: number;
    readonly siteBytes: number;
    readonly overridden: boolean;
    readonly used: number;
  };
  readonly placement: string;
  readonly candidates: readonly PreviewCandidate[];
  readonly picked: readonly PreviewPicked[];
  readonly omittedCount: number;
  readonly heldCount: number;
  readonly notRead: Readonly<Partial<Record<"user" | "portable" | "team" | "site", number>>>;
  readonly hidden: {
    readonly personalMemories: number;
    readonly portableMemories: number;
    readonly personalNotes: number;
  } | null;
  readonly rendered: {
    readonly known: string;
    readonly held: string;
    readonly picks: string;
    readonly dropped: number;
  } | null;
  readonly notes: {
    readonly enabled: boolean;
    readonly files: readonly PreviewNotesFile[];
    readonly topics: readonly { readonly scope: "user" | "project"; readonly path: string }[];
  };
  readonly vectors: { readonly status: VectorStatus; readonly waited: boolean };
  readonly recall: readonly { readonly item: PreviewItem; readonly layer: PreviewLayer }[] | null;
  readonly weights: Readonly<Record<string, number>>;
}

/**
 * One preview. `teamId` is sent as `X-Kaiju-Team` (My memory and the Workspace console preview the
 * active Workspace; the Site console sends it when there is one).
 */
export function previewMemory(
  level: WorkbenchLevel,
  teamId: string | undefined,
  request: PreviewRequest,
  fetchFn?: typeof fetch,
): Promise<ApiResult<PreviewResult>> {
  return apiRequest<PreviewResult>(PATHS[level], {
    method: "POST",
    json: previewBody(request),
    teamId,
    fetchFn,
  });
}

/** Plain words for the preview's refusals; the server's own sentence otherwise. */
export function describePreviewError(error: ApiError): string {
  switch (error.code) {
    case "rate_limited":
      return "That's a lot of previews in a minute. Wait a moment and try again.";
    case "message_not_found":
      return "That message can't be a starting point: only your own messages can.";
    case "member_not_found":
      return "That member was not found in this workspace.";
    case "agent_not_found":
      return "That agent was not found.";
    case "project_not_found":
      return "That project was not found.";
    default:
      return error.message;
  }
}

// ----------------------------------------------------------------------------- words

/** The place a memory comes from, as the Workbench names it (MW-7, §5.3). */
export const LAYER_LABELS: Readonly<Record<PreviewLayer, string>> = {
  policy: "Site Policy",
  user: "Personal",
  portable: "All my workspaces",
  team: "Workspace",
  site: "Site",
};

/** Delivery groups of Picked (§5.3): Policy, pinned, then each layer. */
export const LAYER_ORDER: readonly PreviewLayer[] = ["policy", "user", "portable", "team", "site"];

/** The reason chips (§5.1); `picked` never shows under Not picked. */
export const VERDICT_LABELS: Readonly<Record<Verdict, string>> = {
  picked: "Picked",
  not_eligible: "No word or meaning matched",
  did_not_fit: "Did not fit the budget",
  lane_off: "Switched off",
  agent_setting: "Agent's Memory setting",
  archived: "Archived",
  superseded: "Superseded",
  sandbox_cap: "Dropped by the sandbox",
  placement: "Placement",
};

export const VECTOR_STATUS_TEXT: Readonly<Record<VectorStatus, string>> = {
  used: "Meaning search was used.",
  not_needed: "Meaning search was not needed: nothing here has meaning vectors to compare.",
  no_model:
    "Meaning search was skipped: no embedding model is set, so only words matched (keywords only).",
  no_pgvector: "Meaning search was skipped: the database has no vector support (keywords only).",
  over_time_budget:
    "Meaning search was skipped: the embedding model answered too slowly for a run (keywords only). Turn on Wait for meaning search to see what it would add.",
  failed: "Meaning search failed this time (keywords only). Try again.",
  no_workspace:
    "Site layers only uses keyword search: meaning search needs a workspace to pay for it.",
};

export const SETTING_TEXT: Readonly<Record<PreviewResult["agent"]["setting"], string>> = {
  all: "Notes and memories",
  notes_only: "Notes only",
  off: "Off",
};

/** "1.2 KiB" (one decimal under 10 KiB), bytes below 1 KiB. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  return `${kib < 10 ? kib.toFixed(1) : Math.round(kib)} KiB`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "3 personal memories hidden" and friends (MW-7); null when nothing is hidden. */
export function hiddenText(hidden: PreviewResult["hidden"]): string | null {
  if (hidden === null) return null;
  const parts = [
    hidden.personalMemories > 0
      ? plural(hidden.personalMemories, "personal memory", "personal memories")
      : null,
    hidden.portableMemories > 0
      ? plural(
          hidden.portableMemories,
          "memory from all workspaces",
          "memories from all workspaces",
        )
      : null,
    hidden.personalNotes > 0
      ? plural(hidden.personalNotes, "personal note", "personal notes")
      : null,
  ].filter((p): p is string => p !== null);
  if (parts.length === 0) return "No personal memories hidden.";
  return `${parts.join(", ")} hidden. Members see their own in My memory › Workbench.`;
}

/** Candidates left out, with the counts per verdict and layer the filters offer. */
export function notPicked(result: PreviewResult): readonly PreviewCandidate[] {
  return result.candidates.filter((c) => c.verdict !== "picked");
}

export function countBy<K extends string>(
  list: readonly PreviewCandidate[],
  key: (c: PreviewCandidate) => K,
): ReadonlyMap<K, number> {
  const out = new Map<K, number>();
  for (const c of list) out.set(key(c), (out.get(key(c)) ?? 0) + 1);
  return out;
}

/** The row's candidate (for Details) of a picked item. */
export function candidateOf(result: PreviewResult, itemId: string): PreviewCandidate | undefined {
  return result.candidates.find((c) => c.item.id === itemId);
}

/**
 * Hands the prompt of an answer's message to My memory › Workbench ("Why these memories?", MW-9):
 * the run id goes in the address, the text through session storage (it can be long, and it stays
 * out of the address bar and history).
 */
const PROMPT_KEY = (runId: string) => `kaiju.workbench.prompt.${runId}`;

export function workbenchHref(runId: string): string {
  return `/me/memory?tab=workbench&run=${encodeURIComponent(runId)}`;
}

export function stashPrompt(runId: string, prompt: string): void {
  try {
    window.sessionStorage.setItem(PROMPT_KEY(runId), prompt.slice(0, PROMPT_MAX_CHARS));
  } catch {
    // Storage off: the Workbench opens with an empty prompt and says so.
  }
}

export function takePrompt(runId: string): string | null {
  try {
    return window.sessionStorage.getItem(PROMPT_KEY(runId));
  } catch {
    return null;
  }
}

// ----------------------------------------------------------------------------- pickers

export interface PreviewAgent {
  readonly key: string;
  readonly name: string;
  readonly agent: { readonly scope: "team" | "site"; readonly id: string };
}

/**
 * The agents to preview with: those the viewer may run. A Workspace agent is `team`; Site (gallery)
 * and personal agents are `site`. Personal agents only in the viewer's own view (MW-7).
 */
export async function listPreviewAgents(
  teamId: string,
  withPersonal: boolean,
): Promise<ApiResult<readonly PreviewAgent[]>> {
  const res = await apiRequest<{
    agents: { id: string; name: string; scope: "team" | "personal" | "gallery" }[];
  }>("/v1/agents/runnable?limit=200", { teamId });
  if (!res.ok) return res;
  return {
    ...res,
    data: res.data.agents
      .filter((a) => withPersonal || a.scope !== "personal")
      .map((a) => ({
        key: `${a.scope === "team" ? "team" : "site"}:${a.id}`,
        name: a.scope === "personal" ? `${a.name} (yours)` : a.name,
        agent: { scope: a.scope === "team" ? ("team" as const) : ("site" as const), id: a.id },
      })),
  };
}
