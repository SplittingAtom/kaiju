import { afterEach, describe, expect, it, vi } from "vitest";
import {
  reciprocalRank,
  rerankEndpointFromEnv,
  rerankOrder,
  rerankScores,
  summariseRerank,
  formatRerankSummary,
} from "./rerank-endpoint.js";

/** KOBE-1075 spike: the relevance harness's reranker helpers. */
describe("rerankEndpointFromEnv", () => {
  it("is undefined without a URL", () => {
    expect(rerankEndpointFromEnv({})).toBeUndefined();
  });

  it("parses the candidate counts, dropping bad ones, sorted and unique", () => {
    const e = rerankEndpointFromEnv({
      KAIJU_EVAL_RERANK_URL: "http://rr:8080/",
      KAIJU_EVAL_RERANK_N: "32, 8,x,0,8,100",
    });
    expect(e).toEqual({ url: "http://rr:8080", model: "reranker", key: undefined, ns: [8, 32] });
  });

  it("defaults the counts", () => {
    expect(rerankEndpointFromEnv({ KAIJU_EVAL_RERANK_URL: "http://rr" })?.ns).toEqual([8, 16, 32]);
  });
});

describe("rerankOrder", () => {
  it("orders by score, ties keep the original order", () => {
    expect(rerankOrder(["a", "b", "c", "d"], [0.1, 0.9, 0.1, 0.5])).toEqual(["b", "d", "a", "c"]);
  });

  it("a missing score sorts last", () => {
    expect(rerankOrder(["a", "b"], [Number.NEGATIVE_INFINITY, -3])).toEqual(["b", "a"]);
  });
});

describe("reciprocalRank", () => {
  it("is 1/rank of the first expected id, 0 when absent", () => {
    expect(reciprocalRank(["x", "b", "a"], ["a", "b"])).toBe(0.5);
    expect(reciprocalRank(["x"], ["a"])).toBe(0);
  });
});

describe("rerankScores", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("maps the server's results back to document order", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        results: [
          { index: 1, relevance_score: 2 },
          { index: 0, relevance_score: -1 },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const e = rerankEndpointFromEnv({ KAIJU_EVAL_RERANK_URL: "http://rr" });
    expect(e).toBeDefined();
    if (!e) return;
    expect(await rerankScores(e, "q", ["d0", "d1"])).toEqual([-1, 2]);
    expect(fetchMock).toHaveBeenCalledWith("http://rr/reranking", expect.anything());
  });

  it("throws on an error status, and skips the call for no documents", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("no", { status: 503 })),
    );
    const e = rerankEndpointFromEnv({ KAIJU_EVAL_RERANK_URL: "http://rr" });
    if (!e) throw new Error("endpoint");
    await expect(rerankScores(e, "q", ["d"])).rejects.toThrow("503");
    expect(await rerankScores(e, "q", [])).toEqual([]);
  });
});

describe("summariseRerank", () => {
  it("averages per list and count, overall and per style", () => {
    const row = (style: string, rerankRecall: number, ms: number) => ({
      id: "q",
      style,
      source: "recall" as const,
      n: 8,
      docs: 8,
      baseRecall: 0.5,
      rerankRecall,
      baseMrr: 0.5,
      rerankMrr: 1,
      ms,
    });
    const s = summariseRerank([row("literal", 1, 10), row("paraphrase", 0, 30)]);
    expect(s.map((r) => [r.style, r.queries, r.rerankRecall])).toEqual([
      ["all", 2, 0.5],
      ["literal", 1, 1],
      ["paraphrase", 1, 0],
    ]);
    expect(s[0]).toMatchObject({ p50: 30, p95: 30, baseMrr: 0.5, rerankMrr: 1 });
    expect(formatRerankSummary("m", s)).toContain("| recall | 8 | all | 2 |");
  });
});
