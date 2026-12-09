import type { KaijuTx } from "@kaiju/db";
import type { ItemRow } from "../items/item-row.js";
import { queryWords, readRecallItemRows, recallCandidates } from "../items/run-memory.js";
import { rankRecall, type SelectLane } from "../items/select.js";
import { mergeVectorRows } from "../items/vector-leg.js";
import type { PreviewResult } from "./types.js";
import { layerOf } from "./verdicts.js";

/**
 * What `recall({ query })` would answer for the prompt (MW-D1), as `recallItems` computes it:
 * keyword rows of the same lanes (Policy ranked like any lane), merged with the vector rows the
 * preview's leg already read (the same text and model as recall's own embedding), then
 * `rankRecall`. Same viewpoint as the preview: only `lanes` are read.
 */
export async function previewRecall(
  tx: KaijuTx,
  who: { readonly teamId: string; readonly userId: string },
  prompt: string,
  policy: boolean,
  lanes: readonly SelectLane[],
  vectorRows: readonly ItemRow[] | undefined,
): Promise<NonNullable<PreviewResult["recall"]>> {
  const keyword = await readRecallItemRows(tx, who, queryWords(prompt), policy, lanes);
  const rows = vectorRows === undefined ? keyword : mergeVectorRows(keyword, vectorRows, lanes);
  const candidates = recallCandidates(rows, lanes, prompt);
  return rankRecall(candidates.lanes, candidates.policy).map((item) => ({
    item,
    layer: layerOf(item),
  }));
}
