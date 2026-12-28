import { afterEach, describe, expect, it, vi } from "vitest";
import {
  REQUEST_FAILURES_PATH,
  apiRouteOf,
  createFailureQueue,
  pageRouteOf,
  reportRequestFailure,
  setRequestFailureSink,
  type RequestFailureReport,
} from "./request-failures";

describe("request failure reports (KOBE-1155)", () => {
  afterEach(() => setRequestFailureSink(undefined));

  it("folds ids out of API paths and drops the query", () => {
    expect(apiRouteOf("/v1/threads/0b5c3f9e-1c2d-4e5f-8a9b-0c1d2e3f4a5b/messages?q=secret")).toBe(
      "/v1/threads/[id]/messages",
    );
    expect(apiRouteOf("/v1/runs/abc123def/events")).toBe("/v1/runs/[id]/events");
    expect(apiRouteOf("/v1/workspace/files")).toBe("/v1/workspace/files");
    expect(pageRouteOf("/agents/0b5c3f9e-1c2d-4e5f-8a9b-0c1d2e3f4a5b")).toBe("/agents/[id]");
  });

  it("hands reports to the sink with page facts, never throwing", () => {
    const seen: RequestFailureReport[] = [];
    setRequestFailureSink((r) => seen.push(r));
    reportRequestFailure({ kind: "network", method: "GET", path: "/v1/me?x=1", ms: 12 });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ kind: "network", method: "GET", route: "/v1/me", ms: 12 });
    expect(typeof seen[0]?.online).toBe("boolean");
    setRequestFailureSink(() => {
      throw new Error("boom");
    });
    expect(() =>
      reportRequestFailure({ kind: "recovered", method: "GET", path: "/v1/me", ms: 1 }),
    ).not.toThrow();
  });

  it("batches and posts with keepalive to its own endpoint, at most 20 per request", () => {
    const send = vi.fn();
    const q = createFailureQueue(send);
    const r: RequestFailureReport = {
      kind: "network",
      method: "GET",
      route: "/v1/me",
      page: "/",
      online: true,
      visible: true,
      ms: 1,
    };
    for (let i = 0; i < 25; i += 1) q.add(r);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toHaveLength(20);
    q.flush();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]?.[0]).toHaveLength(5);
    q.flush();
    expect(send).toHaveBeenCalledTimes(2);
    expect(REQUEST_FAILURES_PATH).toBe("/v1/telemetry/request-failures");
  });
});
