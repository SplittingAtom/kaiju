import type { KaijuDb } from "@kaiju/db";
import { RECALL_EMBED_DEADLINE_MS, type PreviewVectorAnswer } from "../embeddings/service.js";
import type { QueryVector } from "../embeddings/service.js";
import type { ItemRow } from "../items/item-row.js";
import type { SelectLane } from "../items/select.js";
import { RECALL_VECTOR_QUERY_TIMEOUT_MS } from "../items/recall-items.js";
import {
  VECTOR_LEG_DEADLINE_MS,
  VECTOR_QUERY_TIMEOUT_MS,
  readVectorRows,
  startVectorLeg,
} from "../items/vector-leg.js";
import type { PreviewVectorStatus } from "./types.js";

/**
 * The preview's vector leg (KOBE-956, MW-D2): the run's own leg (`startVectorLeg`,
 * `readVectorRows`) over the lanes the preview may read, with the run's 45 ms deadline, or with
 * the recall deadline when the viewer asks to wait for it. It records why it was not used.
 */

/** The query embedding the preview asks for (`MemoryEmbeddings.previewVector`; tests fake it). */
export interface PreviewEmbedder {
  previewVector(
    input: { readonly teamId: string; readonly userId: string; readonly message: string },
    deadlineMs: number,
  ): Promise<PreviewVectorAnswer>;
}

/** With "wait for the vector leg": the embedding and the statement get the recall's deadlines. */
export const PREVIEW_VECTOR_WAIT_MS = RECALL_EMBED_DEADLINE_MS + RECALL_VECTOR_QUERY_TIMEOUT_MS;

export interface PreviewLeg {
  /** Passed as the pick's `vectorLeg`; resolves to undefined when not used. */
  readonly start: () => Promise<readonly ItemRow[] | undefined>;
  /** Why (after `start` resolved); `not_needed` when it never started. */
  readonly status: () => PreviewVectorStatus;
  /** The query vector, when it came (the preview's `recall` reuses it: same text, same model). */
  readonly vector: () => QueryVector | undefined;
}

export function previewLeg(
  db: KaijuDb,
  who: { readonly teamId: string; readonly userId: string },
  lanes: readonly SelectLane[],
  message: string,
  embedder: PreviewEmbedder | undefined,
  wait: boolean,
): PreviewLeg {
  let status: PreviewVectorStatus = "not_needed";
  let query: QueryVector | undefined;
  const deadline = wait ? PREVIEW_VECTOR_WAIT_MS : VECTOR_LEG_DEADLINE_MS;
  const timeout = wait ? RECALL_VECTOR_QUERY_TIMEOUT_MS : VECTOR_QUERY_TIMEOUT_MS;
  const start = async () => {
    if (embedder === undefined) {
      status = "no_model";
      return undefined;
    }
    if (lanes.length === 0) return undefined;
    let skipped: PreviewVectorStatus | undefined;
    const vector = embedder.previewVector({ ...who, message }, deadline).then((answer) => {
      if ("skipped" in answer) {
        skipped = answer.skipped;
        return undefined;
      }
      query = answer.vector;
      return answer.vector;
    });
    const read: typeof readVectorRows = async (d, w, q) => {
      try {
        return await readVectorRows(d, w, q, timeout, lanes);
      } catch (err) {
        skipped = "failed";
        throw err;
      }
    };
    const rows = await startVectorLeg(db, who, vector, deadline, read);
    status = rows !== undefined ? "used" : (skipped ?? "over_time_budget");
    return rows;
  };
  return { start, status: () => status, vector: () => query };
}
