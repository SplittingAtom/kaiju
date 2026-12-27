import { z } from "zod";

/**
 * KOBE-1075 spike: the relevance harness's reranker, a llama.cpp server started with
 * `--reranking` (`POST <url>/reranking`, Jina/Cohere-style body), called directly. From the
 * operator's shell, never committed:
 *   KAIJU_EVAL_RERANK_URL    base URL of the server (`/reranking` is appended)
 *   KAIJU_EVAL_RERANK_MODEL  label for the report (the server's `--alias`)
 *   KAIJU_EVAL_RERANK_N      comma-separated candidate counts to rerank (default 8,16,32)
 *   KAIJU_EVAL_RERANK_KEY    bearer key, if the server needs one
 * Needs the hybrid mode too (KAIJU_EVAL_EMBED_URL): only hybrid candidates are reranked.
 */
export interface RerankEndpoint {
  readonly url: string;
  readonly model: string;
  readonly key: string | undefined;
  readonly ns: readonly number[];
}

const DEFAULT_NS = [8, 16, 32] as const;

export function rerankEndpointFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): RerankEndpoint | undefined {
  const url = env.KAIJU_EVAL_RERANK_URL?.replace(/\/+$/, "");
  if (!url) return undefined;
  const ns = (env.KAIJU_EVAL_RERANK_N ?? "")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0 && n <= 64);
  return {
    url,
    model: env.KAIJU_EVAL_RERANK_MODEL || "reranker",
    key: env.KAIJU_EVAL_RERANK_KEY || undefined,
    ns: ns.length > 0 ? [...new Set(ns)].sort((a, b) => a - b) : DEFAULT_NS,
  };
}

const rerankResponseSchema = z.object({
  results: z.array(z.object({ index: z.number().int().min(0), relevance_score: z.number() })),
});

/** One relevance score per document, in the documents' order. */
export async function rerankScores(
  e: RerankEndpoint,
  query: string,
  documents: readonly string[],
): Promise<number[]> {
  if (documents.length === 0) return [];
  const res = await fetch(`${e.url}/reranking`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(e.key ? { authorization: `Bearer ${e.key}` } : {}),
    },
    body: JSON.stringify({ model: e.model, query, documents, top_n: documents.length }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`rerank endpoint answered ${res.status}`);
  const { results } = rerankResponseSchema.parse(await res.json());
  const scores = documents.map(() => Number.NEGATIVE_INFINITY);
  for (const r of results) if (r.index < scores.length) scores[r.index] = r.relevance_score;
  return scores;
}

/** `ids` reordered by `scores` (highest first; ties keep their original order). Pure. */
export function rerankOrder(ids: readonly string[], scores: readonly number[]): string[] {
  return ids
    .map((id, at) => ({ id, at, score: scores[at] ?? Number.NEGATIVE_INFINITY }))
    .sort((a, b) => b.score - a.score || a.at - b.at)
    .map((r) => r.id);
}

/** 1 / rank of the first expected id in `ranked`, 0 when none is there. */
export function reciprocalRank(ranked: readonly string[], expected: readonly string[]): number {
  const want = new Set(expected);
  const at = ranked.findIndex((id) => want.has(id));
  return at < 0 ? 0 : 1 / (at + 1);
}

/** One query's outcome for one candidate list and one rerank count. */
export interface RerankRow {
  readonly id: string;
  readonly style: string;
  /** Which hybrid list was reranked: the selector's relevance order or the recall tool's. */
  readonly source: "selector" | "recall";
  readonly n: number;
  /** Documents actually sent (fewer than `n` when the list is shorter). */
  readonly docs: number;
  readonly baseRecall: number;
  readonly rerankRecall: number;
  readonly baseMrr: number;
  readonly rerankMrr: number;
  readonly ms: number;
  /** The documents sent (fixture ids, in the hybrid order) and their scores: for offline fusion. */
  readonly top?: readonly string[];
  readonly scores?: readonly number[];
}

export interface RerankSummary {
  readonly source: RerankRow["source"];
  readonly n: number;
  readonly style: string;
  readonly queries: number;
  readonly docs: number;
  readonly baseRecall: number;
  readonly rerankRecall: number;
  readonly baseMrr: number;
  readonly rerankMrr: number;
  readonly p50: number;
  readonly p95: number;
}

const avg = (xs: readonly number[]) =>
  xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
const nearestRank = (xs: readonly number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0;
};

/** Means per (source, n), overall (`style` "all") and per style. Pure. */
export function summariseRerank(rows: readonly RerankRow[]): RerankSummary[] {
  const keys = [...new Set(rows.map((r) => `${r.source}|${r.n}`))];
  const styles = ["all", ...new Set(rows.map((r) => r.style))];
  return keys.flatMap((key) => {
    const [source, n] = key.split("|") as [RerankRow["source"], string];
    return styles.flatMap((style) => {
      const g = rows.filter(
        (r) => `${r.source}|${r.n}` === key && (style === "all" || r.style === style),
      );
      if (g.length === 0) return [];
      const ms = g.filter((r) => r.docs > 0).map((r) => r.ms);
      return [
        {
          source,
          n: Number(n),
          style,
          queries: g.length,
          docs: avg(g.map((r) => r.docs)),
          baseRecall: avg(g.map((r) => r.baseRecall)),
          rerankRecall: avg(g.map((r) => r.rerankRecall)),
          baseMrr: avg(g.map((r) => r.baseMrr)),
          rerankMrr: avg(g.map((r) => r.rerankMrr)),
          p50: nearestRank(ms, 0.5),
          p95: nearestRank(ms, 0.95),
        },
      ];
    });
  });
}

export function formatRerankSummary(model: string, s: readonly RerankSummary[]): string {
  const f = (x: number) => x.toFixed(3);
  return [
    `| ${model}: list | N | style | queries | docs sent | recall@8 before → after | MRR before → after | rerank ms p50 / p95 |`,
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...s.map(
      (r) =>
        `| ${r.source} | ${r.n} | ${r.style} | ${r.queries} | ${r.docs.toFixed(1)} | ${f(r.baseRecall)} → ${f(r.rerankRecall)} | ${f(r.baseMrr)} → ${f(r.rerankMrr)} | ${r.p50.toFixed(0)} / ${r.p95.toFixed(0)} |`,
    ),
  ].join("\n");
}
