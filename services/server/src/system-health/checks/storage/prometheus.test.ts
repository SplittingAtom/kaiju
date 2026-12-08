import { describe, expect, it } from "vitest";
import { createPrometheusClient, parseVector, PROM_QUERIES, queryText } from "./prometheus.js";

// KOBE-929 (SH-2 ac-2): the Prometheus client sends fixed queries only, bounded by a timeout, and
// answers a fixed reason on any failure.

const URL_ = "http://prometheus.example.test:9090/";

function fakeFetch(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond(url, init);
  }) as unknown as typeof fetch;
  return { f, calls };
}

const vector = (result: unknown[]) =>
  new Response(JSON.stringify({ status: "success", data: { resultType: "vector", result } }), {
    status: 200,
  });

describe("createPrometheusClient", () => {
  it("is not configured without a URL, and sends nothing", async () => {
    const { f, calls } = fakeFetch(() => vector([]));
    const c = createPrometheusClient({ url: undefined, fetch: f });
    expect(await c.query("clockSkew")).toEqual({ ok: false, reason: "not_configured" });
    expect(calls).toHaveLength(0);
  });

  it("sends the fixed query as an instant query with the bearer token and a timeout", async () => {
    const { f, calls } = fakeFetch(() =>
      vector([{ metric: { instance: "node-a:9100" }, value: [1, "0.25"] }]),
    );
    const c = createPrometheusClient({ url: URL_, token: "t0ken", fetch: f });
    expect(await c.query("clockSkew")).toEqual({
      ok: true,
      samples: [{ labels: { instance: "node-a:9100" }, value: 0.25 }],
    });
    const call = calls[0];
    expect(call?.url).toBe(
      `http://prometheus.example.test:9090/api/v1/query?query=${encodeURIComponent(PROM_QUERIES.clockSkew)}`,
    );
    expect((call?.init.headers as Record<string, string>).authorization).toBe("Bearer t0ken");
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    ["a network error", () => Promise.reject(new Error("connect ECONNREFUSED")), "unreachable"],
    ["a 503", () => new Response("down", { status: 503 }), "unreachable"],
    ["a 401", () => new Response("no", { status: 401 }), "unauthorized"],
    [
      "a 400",
      () => new Response(JSON.stringify({ status: "error" }), { status: 400 }),
      "bad_answer",
    ],
    ["not JSON", () => new Response("<html>", { status: 200 }), "bad_answer"],
    [
      "a matrix",
      () =>
        new Response(
          JSON.stringify({ status: "success", data: { resultType: "matrix", result: [] } }),
        ),
      "bad_answer",
    ],
  ])("answers a fixed reason for %s", async (_what, respond, reason) => {
    const { f } = fakeFetch(respond as () => Response);
    const c = createPrometheusClient({ url: URL_, fetch: f });
    expect(await c.query("nodeDisk")).toEqual({ ok: false, reason });
  });

  it("gives up after its timeout", async () => {
    const { f } = fakeFetch(
      (_u, init) =>
        new Promise((_, reject) =>
          init.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
        ),
    );
    const c = createPrometheusClient({ url: URL_, fetch: f, timeoutMs: 20 });
    expect(await c.query("nodeDisk")).toEqual({ ok: false, reason: "unreachable" });
  });
});

describe("queryText", () => {
  it("fills the namespace only with a DNS label", () => {
    expect(queryText("scrape", { ns: "kaiju" })).toBe('up{namespace="kaiju"}');
    expect(() => queryText("scrape", { ns: 'x"} or vector(1) #' })).toThrow(/DNS label/);
    expect(() => queryText("scrape")).toThrow(/DNS label/);
  });
});

describe("parseVector", () => {
  it("skips samples that are not numbers", () => {
    expect(
      parseVector({
        status: "success",
        data: {
          resultType: "vector",
          result: [{ metric: {}, value: [1, "NaN"] }, { value: [1, "2"] }],
        },
      }),
    ).toEqual([{ labels: {}, value: 2 }]);
  });
});
