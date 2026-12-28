import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchResilient } from "./resilient-fetch";
import { setRequestFailureSink, type RequestFailureReport } from "./request-failures";

const noWait = async () => undefined;

function failing(times: number, then: () => Response = () => new Response("{}")) {
  let n = 0;
  return vi.fn(async () => {
    n += 1;
    if (n <= times) throw new TypeError("Failed to fetch");
    return then();
  });
}

describe("fetchResilient (KOBE-1155)", () => {
  const reports: RequestFailureReport[] = [];
  afterEach(() => {
    reports.length = 0;
    setRequestFailureSink(undefined);
  });
  const sink = () => setRequestFailureSink((r) => reports.push(r));

  it("retries a replayable request once after a network failure and reports it recovered", async () => {
    sink();
    const fetchFn = failing(1);
    const out = await fetchResilient(
      fetchFn,
      "/v1/me",
      { method: "GET" },
      { replayable: true, wait: noWait },
    );
    expect(out.ok).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(reports.map((r) => r.kind)).toEqual(["recovered"]);
  });

  it("gives up after the one retry and reports the failure", async () => {
    sink();
    const fetchFn = failing(5);
    const out = await fetchResilient(
      fetchFn,
      "/v1/me",
      { method: "GET" },
      { replayable: true, wait: noWait },
    );
    expect(out).toEqual({ ok: false, aborted: false });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(reports.map((r) => r.kind)).toEqual(["network"]);
  });

  it("never repeats a request that is not safe to repeat", async () => {
    sink();
    const fetchFn = failing(1);
    const out = await fetchResilient(
      fetchFn,
      "/v1/x",
      { method: "POST" },
      { replayable: false, wait: noWait },
    );
    expect(out).toEqual({ ok: false, aborted: false });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(reports.map((r) => r.kind)).toEqual(["network"]);
  });

  it("tells an abort apart: no retry, no report", async () => {
    sink();
    const ctl = new AbortController();
    const fetchFn = vi.fn(async () => {
      ctl.abort();
      throw new DOMException("The user aborted a request.", "AbortError");
    });
    const out = await fetchResilient(
      fetchFn,
      "/v1/me",
      { method: "GET", signal: ctl.signal },
      { replayable: true, wait: noWait },
    );
    expect(out).toEqual({ ok: false, aborted: true });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(reports).toEqual([]);
  });

  it("reads the body inside the attempt, so a reset mid-body is retried, not thrown", async () => {
    sink();
    let n = 0;
    const fetchFn = vi.fn(async () => {
      n += 1;
      if (n === 1) {
        const body = new ReadableStream({
          start(c) {
            c.error(new TypeError("network error"));
          },
        });
        return new Response(body);
      }
      return new Response('{"a":1}');
    });
    const out = await fetchResilient(
      fetchFn,
      "/v1/me",
      { method: "GET" },
      { replayable: true, wait: noWait, readText: true },
    );
    expect(out).toMatchObject({ ok: true, text: '{"a":1}' });
    expect(reports.map((r) => r.kind)).toEqual(["recovered"]);
  });

  it("does not retry when aborted during the wait", async () => {
    const ctl = new AbortController();
    const fetchFn = failing(1);
    const out = await fetchResilient(
      fetchFn,
      "/v1/me",
      { method: "GET", signal: ctl.signal },
      {
        replayable: true,
        wait: async () => {
          ctl.abort();
        },
      },
    );
    expect(out).toEqual({ ok: false, aborted: true });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});
