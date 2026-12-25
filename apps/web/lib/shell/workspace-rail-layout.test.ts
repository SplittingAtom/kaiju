// @vitest-environment happy-dom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LAYOUT_SAVE_DELAY_MS, loadRailLayout, useRailLayout } from "./workspace-rail-layout";

/** KOBE-1129 (WR-3): the member's Workspace Rail layout per Workspace, on the server. */
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => {
  vi.useRealTimers();
});

describe("loadRailLayout", () => {
  it("reads the stored layout, keeping section ids in the sizes as sent", async () => {
    const fetchFn = vi.fn(async () =>
      json({ layout: { open: ["projects", "app:lake_picker"], sizes: { "app:lake_picker": 2 } } }),
    );
    expect(await loadRailLayout("t1", fetchFn as typeof fetch)).toEqual({
      open: ["projects", "app:lake_picker"],
      sizes: { "app:lake_picker": 2 },
    });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/v1/team/workspace-rail");
    expect(new Headers(init.headers).get("x-kaiju-team")).toBe("t1");
  });

  it("answers null before a first save and 'failed' when the read fails", async () => {
    expect(await loadRailLayout("t1", (async () => json({ layout: null })) as typeof fetch)).toBe(
      null,
    );
    const log = vi.fn();
    expect(
      await loadRailLayout("t1", (async () => json({ code: "x" }, 500)) as typeof fetch, log),
    ).toBe("failed");
    expect(log).toHaveBeenCalled();
  });
});

describe("useRailLayout", () => {
  it("loads per Workspace and saves the member's change once, debounced", async () => {
    const calls: { method: string; team: string | null; body: unknown }[] = [];
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({
        method,
        team: new Headers(init?.headers).get("x-kaiju-team"),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return method === "GET" ? json({ layout: null }) : json({ layout: {} });
    });
    const { result } = renderHook(() => useRailLayout("t1", fetchFn as unknown as typeof fetch));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.stored).toBeNull();
    vi.useFakeTimers();
    act(() => result.current.commit({ open: ["memory"], sizes: {} }));
    act(() => result.current.commit({ open: ["memory", "projects"], sizes: { memory: 2 } }));
    expect(result.current.stored).toEqual({ open: ["memory", "projects"], sizes: { memory: 2 } });
    act(() => vi.advanceTimersByTime(LAYOUT_SAVE_DELAY_MS + 10));
    const puts = calls.filter((c) => c.method === "PUT");
    expect(puts).toEqual([
      { method: "PUT", team: "t1", body: { open: ["memory", "projects"], sizes: { memory: 2 } } },
    ]);
  });
});
