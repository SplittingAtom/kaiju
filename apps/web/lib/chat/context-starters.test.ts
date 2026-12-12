import type {
  ContextStarterArtifact,
  ContextStartersRequest,
  ContextStartersResponse,
} from "@kaiju/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiResult } from "../api/client";
import {
  artifactsOfDraft,
  CONTEXT_STARTERS_DEBOUNCE_MS,
  ContextStarterLoader,
  type ContextStartersCall,
} from "./context-starters";

/**
 * KOBE-1002 (spec smart-starters §7.3 "Debounce, limits, ordering", §7.4): the template stage at
 * once, the model stage 600 ms after the last change with the previous request aborted, answers
 * for an older attachment set dropped, a model failure keeping the template chips (CSD-2), and a
 * `403 disabled` stopping the asking.
 */
interface Call {
  readonly body: ContextStartersRequest;
  readonly signal: AbortSignal;
  answer(result: ApiResult<ContextStartersResponse>): void;
}

let calls: Call[];
const call: ContextStartersCall = (body, signal) =>
  new Promise((resolve) => calls.push({ body, signal, answer: resolve }));

const ok = (
  source: ContextStartersResponse["source"],
  ...labels: string[]
): ApiResult<ContextStartersResponse> => ({
  ok: true,
  status: 200,
  data: { source, chips: labels.map((label) => ({ label, prompt: `${label}.` })) },
});
const refused = (status: number, code: string): ApiResult<ContextStartersResponse> => ({
  ok: false,
  error: { status, code, message: code },
});

const FILE: ContextStarterArtifact = {
  kind: "upload",
  fileId: "00000000-0000-4000-8000-000000000001",
};
const TABLE: ContextStarterArtifact = {
  kind: "object",
  connectorId: "00000000-0000-4000-8000-0000000000c1",
  objectKind: "table",
  ref: "mlb.lahman.batting",
  name: "batting",
};

const labels = (loader: ContextStarterLoader) => loader.snapshot().chips.map((c) => c.label);
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe("ContextStarterLoader", () => {
  it("asks for template chips at once, then model chips after the debounce, which replace them", async () => {
    const loader = new ContextStarterLoader(call);
    loader.update(null, [FILE]);
    expect(calls.map((c) => c.body.stage)).toEqual(["template"]);
    expect(calls[0]?.body).toEqual({ agentId: null, artifacts: [FILE], stage: "template" });
    expect(loader.snapshot().pending).toBe(true);
    calls[0]?.answer(ok("template", "Summarise q3.csv"));
    await flush();
    expect(labels(loader)).toEqual(["Summarise q3.csv"]);
    expect(loader.snapshot().source).toBe("template");
    expect(loader.snapshot().updates).toBe(0);

    await vi.advanceTimersByTimeAsync(CONTEXT_STARTERS_DEBOUNCE_MS - 1);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.map((c) => c.body.stage)).toEqual(["template", "model"]);
    calls[1]?.answer(ok("model", "Chart revenue by month", "Flag odd values"));
    await flush();
    expect(labels(loader)).toEqual(["Chart revenue by month", "Flag odd values"]);
    expect(loader.snapshot().source).toBe("model");
    expect(loader.snapshot().pending).toBe(false);
    // Announced once.
    expect(loader.snapshot().updates).toBe(1);
  });

  it("waits 600 ms after the last change and aborts the previous request", async () => {
    const loader = new ContextStarterLoader(call);
    loader.update(null, [FILE]);
    await vi.advanceTimersByTimeAsync(400);
    loader.update(null, [FILE, TABLE]);
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(calls.map((c) => c.body.stage)).toEqual(["template", "template"]);
    await vi.advanceTimersByTimeAsync(400);
    // 800 ms after the first change, 400 after the last: no model call yet.
    expect(calls.map((c) => c.body.stage)).toEqual(["template", "template"]);
    await vi.advanceTimersByTimeAsync(200);
    expect(calls.map((c) => c.body.stage)).toEqual(["template", "template", "model"]);
    expect(calls[2]?.body.artifacts).toEqual([FILE, TABLE]);
  });

  it("drops an answer for an older attachment set", async () => {
    const loader = new ContextStarterLoader(call);
    loader.update(null, [FILE]);
    loader.update(null, [TABLE]);
    calls[0]?.answer(ok("template", "Old"));
    await flush();
    expect(labels(loader)).toEqual([]);
    calls[1]?.answer(ok("template", "Describe batting"));
    await flush();
    expect(labels(loader)).toEqual(["Describe batting"]);
  });

  it("the same set again (another order of renders) asks nothing new", () => {
    const loader = new ContextStarterLoader(call);
    loader.update(null, [FILE]);
    loader.update(null, [{ ...FILE }]);
    expect(calls).toHaveLength(1);
    loader.update("00000000-0000-4000-8000-0000000000aa", [FILE]);
    expect(calls).toHaveLength(2);
  });

  it("keeps the template chips when the model stage fails, is rate limited or falls back", async () => {
    for (const answer of [
      ok("template", "Fallback"),
      refused(429, "rate_limited"),
      refused(500, "internal"),
      ok("model"),
    ]) {
      calls = [];
      const loader = new ContextStarterLoader(call);
      loader.update(null, [FILE]);
      calls[0]?.answer(ok("template", "Summarise q3.csv"));
      await vi.advanceTimersByTimeAsync(CONTEXT_STARTERS_DEBOUNCE_MS);
      calls[1]?.answer(answer);
      await flush();
      expect(labels(loader)).toEqual(["Summarise q3.csv"]);
      expect(loader.snapshot().updates).toBe(0);
      expect(loader.snapshot().pending).toBe(false);
    }
  });

  it("a model answer that comes first is not overwritten by the template answer", async () => {
    const loader = new ContextStarterLoader(call);
    loader.update(null, [FILE]);
    await vi.advanceTimersByTimeAsync(CONTEXT_STARTERS_DEBOUNCE_MS);
    calls[1]?.answer(ok("cache", "From the cache"));
    await flush();
    calls[0]?.answer(ok("template", "Template"));
    await flush();
    expect(labels(loader)).toEqual(["From the cache"]);
  });

  it("a failed model reply while the template reply is pending keeps the template chips (review M1)", async () => {
    for (const failure of [refused(500, "internal"), ok("template", "Fallback"), ok("model")]) {
      calls = [];
      const loader = new ContextStarterLoader(call);
      loader.update(null, [FILE]);
      await vi.advanceTimersByTimeAsync(CONTEXT_STARTERS_DEBOUNCE_MS);
      calls[1]?.answer(failure);
      await flush();
      // No empty row while the template stage is still on its way.
      expect(loader.snapshot().pending).toBe(true);
      calls[0]?.answer(ok("template", "Summarise q3.csv"));
      await flush();
      expect(labels(loader)).toEqual(["Summarise q3.csv"]);
      expect(loader.snapshot().pending).toBe(false);
      expect(loader.snapshot().updates).toBe(0);
    }
  });

  it("a new set clears the previous set's chips at once (review LOW)", async () => {
    const loader = new ContextStarterLoader(call);
    loader.update(null, [FILE]);
    calls[0]?.answer(ok("template", "Summarise q3.csv"));
    await flush();
    loader.update(null, [TABLE]);
    expect(labels(loader)).toEqual([]);
    expect(loader.snapshot().pending).toBe(true);
  });

  it("counts every model update, set after set", async () => {
    const loader = new ContextStarterLoader(call);
    loader.update(null, [FILE]);
    await vi.advanceTimersByTimeAsync(CONTEXT_STARTERS_DEBOUNCE_MS);
    calls[1]?.answer(ok("model", "A"));
    await flush();
    loader.update(null, [FILE, TABLE]);
    await vi.advanceTimersByTimeAsync(CONTEXT_STARTERS_DEBOUNCE_MS);
    calls[3]?.answer(ok("model", "B"));
    await flush();
    expect(loader.snapshot().updates).toBe(2);
  });

  it("nothing attached: no request, no chips, the pending request aborted", async () => {
    const loader = new ContextStarterLoader(call);
    loader.update(null, []);
    expect(calls).toHaveLength(0);
    loader.update(null, [FILE]);
    calls[0]?.answer(ok("template", "Summarise q3.csv"));
    await flush();
    loader.update(null, []);
    expect(labels(loader)).toEqual([]);
    expect(loader.snapshot().pending).toBe(false);
    await vi.advanceTimersByTimeAsync(CONTEXT_STARTERS_DEBOUNCE_MS * 2);
    expect(calls).toHaveLength(1);
  });

  it("403 disabled stops asking and tells the owner", async () => {
    const disabled = vi.fn();
    const loader = new ContextStarterLoader(call, { onDisabled: disabled });
    loader.update(null, [FILE]);
    calls[0]?.answer(refused(403, "disabled"));
    await flush();
    expect(disabled).toHaveBeenCalledTimes(1);
    expect(labels(loader)).toEqual([]);
    await vi.advanceTimersByTimeAsync(CONTEXT_STARTERS_DEBOUNCE_MS * 2);
    expect(calls).toHaveLength(1);
  });

  it("a refused template stage (unknown artifact) shows nothing but still tries the model", async () => {
    const loader = new ContextStarterLoader(call);
    loader.update(null, [FILE]);
    calls[0]?.answer(refused(404, "unknown_artifact"));
    await flush();
    expect(labels(loader)).toEqual([]);
    expect(loader.snapshot().pending).toBe(true);
    await vi.advanceTimersByTimeAsync(CONTEXT_STARTERS_DEBOUNCE_MS);
    calls[1]?.answer(refused(404, "unknown_artifact"));
    await flush();
    expect(loader.snapshot().pending).toBe(false);
    expect(labels(loader)).toEqual([]);
  });

  it("dispose aborts what is in flight and asks nothing more", async () => {
    const loader = new ContextStarterLoader(call);
    loader.update(null, [FILE]);
    loader.dispose();
    expect(calls[0]?.signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(CONTEXT_STARTERS_DEBOUNCE_MS);
    expect(calls).toHaveLength(1);
  });

  it("notifies subscribers on every change", async () => {
    const loader = new ContextStarterLoader(call);
    const seen = vi.fn();
    const stop = loader.subscribe(seen);
    loader.update(null, [FILE]);
    calls[0]?.answer(ok("template", "A"));
    await flush();
    expect(seen.mock.calls.length).toBeGreaterThanOrEqual(2);
    stop();
  });
});

describe("artifactsOfDraft", () => {
  const upload = (id: string, status: "uploading" | "done" | "error", fileId?: string) => ({
    id,
    name: `${id}.csv`,
    size: 3,
    mimeType: "text/csv",
    status,
    progress: 1,
    fileId,
  });

  it("finished uploads, then @file chips, then connector objects; others left out", () => {
    const artifacts = artifactsOfDraft({
      files: [
        upload("a", "done", "00000000-0000-4000-8000-000000000001"),
        upload("b", "uploading"),
        upload("c", "error"),
      ],
      mentions: ["data/q3.csv"],
      items: [
        {
          uri: "catalyst://lakehouse/mlb/lahman/batting",
          name: "mlb.lahman.batting",
          kind: "table",
          from: "Lakehouse Picker",
          connectorId: "00000000-0000-4000-8000-0000000000c1",
          attach: {
            ref: "mlb.lahman.batting",
            describe: { tool: "describe_table", arguments: { table: "mlb.lahman.batting" } },
          },
        },
        // No connector known (a sent message's references): not an artifact.
        { uri: "kaiju-reference:view:x", name: "x", kind: "view", from: "" },
        {
          uri: "catalyst://dash/1",
          name: "Sales board",
          kind: "dashboard",
          from: "Catalyst",
          connectorId: "00000000-0000-4000-8000-0000000000c1",
        },
      ],
    });
    expect(artifacts).toEqual([
      { kind: "upload", fileId: "00000000-0000-4000-8000-000000000001" },
      { kind: "workspace_file", path: "data/q3.csv" },
      {
        kind: "object",
        connectorId: "00000000-0000-4000-8000-0000000000c1",
        objectKind: "table",
        ref: "mlb.lahman.batting",
        name: "mlb.lahman.batting",
        describe: { tool: "describe_table", arguments: { table: "mlb.lahman.batting" } },
      },
      {
        kind: "object",
        connectorId: "00000000-0000-4000-8000-0000000000c1",
        objectKind: "item",
        ref: "Sales board",
        name: "Sales board",
      },
    ]);
  });

  it("at most 20, in the order they were added", () => {
    const mentions = Array.from({ length: 25 }, (_, i) => `f${i}.txt`);
    const artifacts = artifactsOfDraft({ files: [], mentions, items: [] });
    expect(artifacts).toHaveLength(20);
    expect(artifacts[0]).toEqual({ kind: "workspace_file", path: "f0.txt" });
  });
});
