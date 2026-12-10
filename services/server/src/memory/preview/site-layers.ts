import type { KaijuTx } from "@kaiju/db";
import {
  semanticContextText,
  semanticMemoryRenderedBytes,
  type RunSemanticMemory,
} from "@kaiju/protocol";
import { applyPlacement, effectivePlacement } from "../items/placement.js";
import { pickSemantic, queryContextText, queryWords } from "../items/run-memory.js";
import type { SelectLane } from "../items/select.js";
import { parseRunMemoryState, siteMemoryStateQuery, type RunMemoryStateRow } from "../switches.js";
import {
  PreviewError,
  chargePreview,
  checkInput,
  curatesSite,
  type PreviewViewer,
} from "./guard.js";
import { PREVIEW_NONCE, type PreviewDeps } from "./preview.js";
import { readInactiveMatches, readMatchedWords } from "./reads.js";
import { previewRecall } from "./recall.js";
import type { PreviewResult } from "./types.js";
import { PREVIEW_WEIGHTS, buildVerdicts, renderedItems } from "./verdicts.js";

/**
 * "Site layers only" (KOBE-957, spec MW-15, MW-16): what every Workspace gets from the Site, Site
 * Policy and Site memories, for a Site admin or Site memory steward, with no Workspace (one they
 * are not a member of, or none). The run path's own pieces as in `previewRunMemory`: the query
 * text of the prompt alone, `pickSemantic` over Policy and the Site lane, the placement, the
 * sandbox's renderer, `rankRecall`.
 *
 * - Only Site tables are read (`site_settings`, `site_memory_*`), in a transaction with no team
 *   set: no Workspace row is in reach (under FORCE RLS none would be visible anyway).
 * - The Workspace switches count as on (each Workspace may turn its Site memories off; Policy
 *   reaches every run regardless). No agent, project or notes: those belong to a Workspace.
 * - Keywords only: the prompt's embedding is paid by a Workspace, and there is none here
 *   (vector status `no_workspace`). Rate limited like every preview.
 */

export interface SiteLayersInput {
  readonly prompt: string;
  /** For this preview only (MW-12), 4 to 16 KiB; absent: the Site's `context_budget_kib`. */
  readonly budgetKib?: number;
}

/**
 * The lane reads take a Workspace id; Site lanes ignore it (`locate("site", ...)`). A value no
 * Workspace has, so a read that did use it would find nothing.
 */
const NO_WORKSPACE = "00000000-0000-0000-0000-000000000000";

export async function previewSiteLayers(
  deps: PreviewDeps,
  viewer: PreviewViewer,
  input: SiteLayersInput,
): Promise<PreviewResult> {
  checkInput(input);
  await chargePreview(deps.db, viewer.userId);
  if (!curatesSite(viewer))
    throw new PreviewError(
      "not_allowed",
      "Only Site admins and Site memory stewards preview the Site layers.",
    );
  return deps.db.transaction((tx) => siteLayersIn(tx, viewer, input));
}

async function siteLayersIn(
  tx: KaijuTx,
  viewer: PreviewViewer,
  input: SiteLayersInput,
): Promise<PreviewResult> {
  const state = (await tx.execute<RunMemoryStateRow>(siteMemoryStateQuery())).rows[0];
  const { memory, settings } = parseRunMemoryState(state);
  const policy = memory.policy;
  const lanes: SelectLane[] = memory.scopes.site ? ["site"] : [];
  const siteBytes = settings.context_budget_kib * 1024;
  const budgetBytes = input.budgetKib === undefined ? siteBytes : input.budgetKib * 1024;
  const who = { teamId: NO_WORKSPACE, userId: viewer.userId };
  const text = queryContextText({ message: input.prompt });
  const pick = await pickSemantic(tx, who, {
    text,
    message: input.prompt,
    sticky: [],
    policy,
    lanes,
    budgetBytes,
  });
  const words = queryWords(text);
  const inactive = await readInactiveMatches(tx, who, ["policy", "site"], words);
  const placement = effectivePlacement(settings.placement, { agentPlaces: true });
  const nothing = !policy && lanes.length === 0;
  const sent: RunSemanticMemory = nothing
    ? { items: [], omitted_count: 0 }
    : applyPlacement(pick.semantic, placement, { budgetBytes });
  const render = nothing ? undefined : semanticContextText(sent, PREVIEW_NONCE, { recall: false });
  const dropped = render?.dropped ?? 0;
  const all = [
    ...pick.policy,
    ...(pick.candidates.site ?? []).map((c) => c.item),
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
    withheld: [],
    policyOff: [],
    inactive,
    matched,
    setting: "all",
  });
  const shown = renderedItems(sent, dropped);
  return {
    viewpoint: "site_layers",
    query: { text, words, sticky: 0, source: "fresh" },
    agent: { setting: "all", notes: false, semantic: true, policy },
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
    heldCount: 0,
    notRead: pick.beyond,
    hidden: null,
    rendered: render
      ? { known: render.known, held: render.held, picks: render.picks, dropped }
      : null,
    notes: { enabled: false, files: [], topics: [] },
    vectors: { status: "no_workspace", waited: false },
    recall: await previewRecall(tx, who, input.prompt, policy, lanes, undefined),
    weights: PREVIEW_WEIGHTS,
  };
}
