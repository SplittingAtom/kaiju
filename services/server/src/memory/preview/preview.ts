import { withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import {
  SEMANTIC_MEMORY_BLOCK_MAX_BYTES,
  SEMANTIC_MEMORY_BLOCK_MIN_BYTES,
  semanticMemoryRenderedBytes,
  type AgentMemorySetting,
  type RunSemanticMemory,
} from "@kaiju/protocol";
import { semanticContextText } from "@kaiju/sandbox-agent/semantic-context";
import { memoryPlan, readAgentMemory, readRunMemoryPlan } from "../../agents/run-memory.js";
import { OPERATION_LIMITS, admitOperation } from "../../operation-limits.js";
import type { RateLimitDb, RateLimitVerdict } from "../../rate-limit.js";
import type { BlobStore } from "../../retention/blobs.js";
import { canAccessProject } from "../access.js";
import { applyPlacement, effectivePlacement } from "../items/placement.js";
import type { ItemRow } from "../items/item-row.js";
import {
  freshQueryContext,
  pickSemantic,
  queryWords,
  readLaneCandidates,
  readQueryContext,
} from "../items/run-memory.js";
import { SELECT_LANES, type SelectLane } from "../items/select.js";
import { previewRecall } from "./recall.js";
import {
  isWorkspaceMember,
  readHiddenCounts,
  readInactiveMatches,
  readMatchedWords,
  readProjectName,
  readSourceRun,
} from "./reads.js";
import { previewNotes } from "./notes.js";
import type { PreviewInput, PreviewResult } from "./types.js";
import { previewLeg, type PreviewEmbedder } from "./vectors.js";
import { PREVIEW_WEIGHTS, buildVerdicts, renderedItems, type WithheldLane } from "./verdicts.js";

/**
 * The Memory Workbench preview (KOBE-956, spec docs/specs/memory-workbench.md §5.1): what an agent
 * would get from Memory for one prompt, and why each memory is or is not in it. The run path's own
 * functions do the work (`readQueryContext` or its fresh twin, `pickSemantic` with the lane read,
 * the vector leg, `rankVectors`, `memoryScore` and `selectRunMemory`, the placement, the sandbox's
 * renderer, `buildRunMemory`'s `MEMORY.md` read, `rankRecall`), so a preview and a run on the same
 * input pick the same items in the same order. It records nothing, starts no sandbox and needs no
 * run; the only cost is the prompt's embedding, paid by the viewer (rate limited by the routes:
 * {@link admitMemoryPreview}).
 *
 * Viewpoint (MW-7) is applied before anything is read: in a shared view the personal and portable
 * lanes and personal notes are never read, for anyone (the viewer included), only counted. In the
 * viewer's own view they are the viewer's own, exactly as a run of theirs reads them. Every
 * Workspace read is inside `withTeam()`.
 */

export interface PreviewDeps {
  readonly db: KaijuDb;
  readonly blobs: BlobStore | undefined;
  /** The prompt's embedding; absent: keywords only (`no_model`). */
  readonly embeddings?: PreviewEmbedder;
}

export interface PreviewViewer {
  readonly userId: string;
}

export type PreviewErrorCode =
  | "invalid_prompt"
  | "invalid_budget"
  | "not_a_member"
  | "agent_not_found"
  | "project_not_found"
  | "message_not_found";

export class PreviewError extends Error {
  constructor(
    readonly code: PreviewErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PreviewError";
  }
}

/** The fence nonce shown in the rendered block (a sandbox derives its own per thread). */
export const PREVIEW_NONCE = "0000000000000000";
/** Longest prompt accepted (the query uses its first 4,000 characters, the trigram 500). */
export const PREVIEW_PROMPT_MAX_CHARS = 20_000;

function checkInput(input: PreviewInput): void {
  if (input.prompt.trim() === "" || input.prompt.length > PREVIEW_PROMPT_MAX_CHARS)
    throw new PreviewError("invalid_prompt", "Type a prompt of at most 20,000 characters.");
  const kib = input.budgetKib;
  if (
    kib !== undefined &&
    (!Number.isInteger(kib) ||
      kib * 1024 < SEMANTIC_MEMORY_BLOCK_MIN_BYTES ||
      kib * 1024 > SEMANTIC_MEMORY_BLOCK_MAX_BYTES)
  )
    throw new PreviewError("invalid_budget", "The budget is a whole number from 4 to 16 KiB.");
}

interface Context {
  readonly text: string;
  readonly sticky: readonly string[];
  readonly memory: Awaited<ReturnType<typeof freshQueryContext>>["memory"];
  readonly settings: Awaited<ReturnType<typeof freshQueryContext>>["settings"];
  readonly setting: AgentMemorySetting;
  readonly projectId: string | null;
  readonly source: "fresh" | "message";
}

/** The query context: a new conversation, or the viewer's own past message (MW-9). */
async function readContext(
  tx: KaijuTx,
  viewer: PreviewViewer,
  input: PreviewInput,
): Promise<Context> {
  const { teamId } = input;
  const agent = input.agent
    ? await readAgentMemory(tx, teamId, input.agent, viewer.userId)
    : undefined;
  if (input.agent && agent === undefined)
    throw new PreviewError("agent_not_found", "That agent was not found in this Workspace.");
  if (input.sourceRunId) {
    const source = await readSourceRun(tx, teamId, viewer.userId, input.sourceRunId);
    if (!source) throw new PreviewError("message_not_found", "That message was not found.");
    const runId = input.sourceRunId;
    const ctx = await readQueryContext(tx, {
      teamId,
      userId: viewer.userId,
      threadId: source.threadId,
      runId,
      message: input.prompt,
    });
    // No agent chosen: the conversation's own (its version's setting, as its runs read it).
    const setting = agent?.setting ?? (await readRunMemoryPlan(tx, { teamId, runId })).setting;
    return { ...ctx, setting, projectId: source.projectId, source: "message" };
  }
  const projectId = input.projectId ?? null;
  const projectName = projectId === null ? null : await readProjectName(tx, teamId, projectId);
  if (projectName === undefined)
    throw new PreviewError("project_not_found", "That project was not found.");
  const ctx = await freshQueryContext(tx, {
    teamId,
    message: input.prompt,
    agentName: agent?.name ?? null,
    projectName,
  });
  return { ...ctx, setting: agent?.setting ?? "all", projectId, source: "fresh" };
}

/** Whose project access counts: may the viewer read it, and would the subject's run get it. */
async function projectAccess(
  tx: KaijuTx,
  viewer: PreviewViewer,
  input: PreviewInput,
  projectId: string | null,
): Promise<{ readonly readable: string | null; readonly withheld?: string }> {
  if (projectId === null) return { readable: null };
  if (!(await canAccessProject(tx, input.teamId, viewer.userId, projectId))) {
    if (input.sourceRunId) return { readable: null };
    throw new PreviewError("project_not_found", "That project was not found.");
  }
  const vp = input.viewpoint;
  if (vp.kind === "member" && !(await canAccessProject(tx, input.teamId, vp.userId, projectId)))
    return { readable: projectId, withheld: "This member cannot open the project." };
  return { readable: projectId };
}

/** The lanes the viewpoint may read (MW-7): all four in the viewer's own view, else shared. */
const readableLanes = (input: PreviewInput): readonly SelectLane[] =>
  input.viewpoint.kind === "self" ? SELECT_LANES : ["team", "site"];

export async function previewRunMemory(
  deps: PreviewDeps,
  viewer: PreviewViewer,
  input: PreviewInput,
): Promise<PreviewResult> {
  checkInput(input);
  return withTeam(deps.db, input.teamId, async (tx) => {
    if (!(await isWorkspaceMember(tx, input.teamId, viewer.userId)))
      throw new PreviewError("not_a_member", "You are not a member of this Workspace.");
    const vp = input.viewpoint;
    if (vp.kind === "member" && !(await isWorkspaceMember(tx, input.teamId, vp.userId)))
      throw new PreviewError("not_a_member", "That person is not a member of this Workspace.");
    return previewIn(tx, deps, viewer, input);
  });
}

async function previewIn(
  tx: KaijuTx,
  deps: PreviewDeps,
  viewer: PreviewViewer,
  input: PreviewInput,
): Promise<PreviewResult> {
  const ctx = await readContext(tx, viewer, input);
  const { memory, settings } = ctx;
  const plan = memoryPlan(ctx.setting);
  const readable = readableLanes(input);
  const switchedOn = SELECT_LANES.filter((l) => memory.scopes[l]);
  const lanes = plan.semantic ? readable.filter((l) => memory.scopes[l]) : [];
  const policy = memory.policy && plan.policy;
  const siteBytes = settings.context_budget_kib * 1024;
  const budgetBytes = input.budgetKib === undefined ? siteBytes : input.budgetKib * 1024;
  const who = { teamId: input.teamId, userId: viewer.userId };
  const leg = previewLeg(
    deps.db,
    who,
    lanes,
    input.prompt,
    deps.embeddings,
    input.waitForVectors === true,
  );
  let legRows: readonly ItemRow[] | undefined;
  const pickInput = { text: ctx.text, message: input.prompt, sticky: ctx.sticky };
  const pick = await pickSemantic(tx, who, {
    ...pickInput,
    policy,
    lanes,
    budgetBytes,
    vectorLeg: async () => (legRows = await leg.start()),
  });

  // What a run would not read, shown with why: lanes switched off or kept out by the agent.
  const withheldLanes = readable.filter((l) => !lanes.includes(l));
  const off = await readLaneCandidates(
    tx,
    who,
    { ...pickInput, policy: !memory.policy, lanes: withheldLanes },
    legRows,
  );
  const withheld: WithheldLane[] = withheldLanes.map((lane) => ({
    lane,
    candidates: off.candidates[lane] ?? [],
    verdict: switchedOn.includes(lane) ? "agent_setting" : "lane_off",
  }));
  const words = queryWords(ctx.text);
  const inactive = await readInactiveMatches(tx, who, ["policy", ...readable], words);

  // The payload as delivered: nothing when nothing applies (`buildRunSemantic`'s rules).
  const placement = effectivePlacement(settings.placement, { agentPlaces: true });
  const nothing =
    (!policy && lanes.length === 0) || (!plan.semantic && pick.semantic.items.length === 0);
  const sent: RunSemanticMemory = nothing
    ? { items: [], omitted_count: 0 }
    : applyPlacement(pick.semantic, placement, { budgetBytes });

  const access = await projectAccess(tx, viewer, input, ctx.projectId);
  const self = input.viewpoint.kind === "self";
  const notes = await previewNotes(tx, deps.blobs, {
    teamId: input.teamId,
    enabled: plan.notes,
    switches: memory.notes,
    personalOwner: self ? viewer.userId : null,
    projectId: access.readable,
    ...(access.withheld ? { projectWithheld: access.withheld } : {}),
  });
  const recallTool = notes.files.some((f) => f.sent) || (plan.notes && memory.notes.user);
  const render = nothing
    ? undefined
    : semanticContextText(sent, PREVIEW_NONCE, { recall: recallTool });
  const dropped = render?.dropped ?? 0;

  const all = [
    ...pick.policy,
    ...SELECT_LANES.flatMap((l) => (pick.candidates[l] ?? []).map((c) => c.item)),
    ...off.policy,
    ...SELECT_LANES.flatMap((l) => (off.candidates[l] ?? []).map((c) => c.item)),
    ...inactive.map((r) => r.item),
  ];
  const matched = await readMatchedWords(tx, all, words);
  const { candidates, picked } = buildVerdicts({
    delivered: {
      policy: pick.policy,
      candidates: pick.candidates,
      selected: pick.semantic,
      sent,
      dropped,
      placement,
      budgetBytes,
    },
    withheld,
    policyOff: off.policy,
    inactive,
    matched,
    setting: ctx.setting,
  });
  const hidden = self
    ? null
    : {
        verdict: "hidden" as const,
        ...(await readHiddenCounts(
          tx,
          input.teamId,
          input.viewpoint.kind === "member" ? input.viewpoint.userId : null,
        )),
      };
  const recall = plan.semantic
    ? await previewRecall(tx, who, input.prompt, memory.policy, lanes, legRows)
    : null;
  const shown = renderedItems(sent, dropped);
  return {
    viewpoint: input.viewpoint.kind,
    query: { text: ctx.text, words, sticky: ctx.sticky.length, source: ctx.source },
    agent: { setting: ctx.setting, notes: plan.notes, semantic: plan.semantic, policy },
    budget: {
      bytes: budgetBytes,
      siteBytes,
      overridden: input.budgetKib !== undefined,
      used: shown.length === 0 ? 0 : semanticMemoryRenderedBytes({ items: shown }),
    },
    placement,
    candidates,
    picked,
    omittedCount: sent.omitted_count + dropped,
    notRead: pick.beyond,
    hidden,
    rendered: render
      ? { known: render.known, held: render.held, picks: render.picks, dropped }
      : null,
    notes,
    vectors: { status: leg.status(), waited: input.waitForVectors === true },
    recall,
    weights: PREVIEW_WEIGHTS,
  };
}

/**
 * Counts one preview against the member's limit (MW-D2: 20 a minute, across Workspaces and
 * levels), for the routes to apply before {@link previewRunMemory}; refused: answer
 * `rateLimited(c, OPERATION_LIMITS.memoryPreview, verdict)`.
 */
export function admitMemoryPreview(
  db: RateLimitDb,
  userId: string,
  now?: number,
): Promise<RateLimitVerdict> {
  return admitOperation(db, OPERATION_LIMITS.memoryPreview, userId, now);
}
