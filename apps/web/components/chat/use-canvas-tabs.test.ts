// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useCanvasTabs } from "./use-canvas-tabs";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

afterEach(() => localStorage.clear());

describe("useCanvasTabs (KOBE-200)", () => {
  it("applies every update queued in one tick: an auto-open and a close", () => {
    const { result } = renderHook(() => useCanvasTabs("kaiju.artifactTabs:t:x"));
    act(() => {
      result.current.openArtifact(id(1));
      result.current.openArtifact(id(2));
    });
    act(() => {
      result.current.autoOpen(id(3));
      result.current.closeTab(id(1));
      result.current.activate(id(2));
    });
    expect(result.current.tabs).toEqual({ open: [id(2), id(3)], active: id(2) });
  });

  it("keeps a tab opened as the thread's conversation comes on screen (KOBE-1214)", () => {
    const { result, rerender } = renderHook(({ on }) => useCanvasTabs("k:a", on), {
      initialProps: { on: undefined as string | undefined },
    });
    act(() => {
      result.current.openArtifact(id(1));
      rerender({ on: "conversation" });
    });
    expect(result.current.tabs).toEqual({ open: [id(1)], active: id(1) });
    expect(result.current.request?.id).toBe(id(1));
  });

  it("starts without tabs in another new conversation", () => {
    const { result, rerender } = renderHook(({ on }) => useCanvasTabs(null, on), {
      initialProps: { on: "new-1" },
    });
    act(() => result.current.openArtifact(id(1)));
    rerender({ on: "new-2" });
    expect(result.current.tabs.open).toEqual([]);
  });

  it("swaps the set with the key and remembers each", () => {
    const { result, rerender } = renderHook(({ key }) => useCanvasTabs(key), {
      initialProps: { key: "k:a" as string | null },
    });
    act(() => result.current.autoOpen(id(1)));
    rerender({ key: "k:b" });
    expect(result.current.tabs.open).toEqual([]);
    rerender({ key: null });
    expect(result.current.tabs.open).toEqual([]);
    rerender({ key: "k:a" });
    expect(result.current.tabs).toEqual({ open: [id(1)], active: id(1) });
  });
});
