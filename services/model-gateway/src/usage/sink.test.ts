import { randomUUID } from "node:crypto";
import type { ModelUsageRecord } from "@kaiju/db";
import pino from "pino";
import { describe, expect, it } from "vitest";
import type { CallRecord } from "../seams.js";
import { DbUsageSink, usageRecordOf } from "./sink.js";

const logger = pino({ level: "silent" });

const call = (over: Partial<CallRecord> = {}): CallRecord => ({
  teamId: randomUUID(),
  userId: randomUUID(),
  sandboxId: randomUUID(),
  runId: undefined,
  route: "openai",
  path: "/v1/chat/completions",
  model: "openai/m",
  status: 200,
  startedAt: new Date(),
  durationMs: 5,
  ttfbMs: 1,
  bytesIn: 10,
  bytesOut: 20,
  errorType: undefined,
  aborted: false,
  usage: { source: "reported", counts: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } },
  ...over,
});

describe("usageRecordOf", () => {
  it("records only model calls that reached Bifrost", () => {
    expect(usageRecordOf(call({ usage: undefined }))).toBeUndefined();
    expect(usageRecordOf(call({ model: undefined }))).toBeUndefined();
    expect(usageRecordOf(call())).toMatchObject({ inputTokens: 1, outputTokens: 2 });
    expect(usageRecordOf(call())?.kind).toBeUndefined();
  });

  it("carries the reasoning split (KOBE-557): null and not estimated when unknown", () => {
    expect(usageRecordOf(call())).toMatchObject({
      reasoningTokens: null,
      reasoningEstimated: false,
    });
    const counts = { input: 1, output: 9, cacheRead: 0, cacheWrite: 0 };
    const usage = {
      source: "reported" as const,
      counts,
      reasoning: { tokens: 7, estimated: true },
    };
    expect(usageRecordOf(call({ usage }))).toMatchObject({
      reasoningTokens: 7,
      reasoningEstimated: true,
    });
  });

  it("records an Orbit eval Job's call as kind orbit with its eval id as the sandbox (KOBE-1038)", () => {
    const evalId = randomUUID();
    expect(usageRecordOf(call({ sandboxId: evalId, orbit: true }))).toMatchObject({
      kind: "orbit",
      sandboxId: evalId,
      runId: undefined,
    });
  });

  it("records a server call's kind, its triggering run and no sandbox (KOBE-234)", () => {
    const runId = randomUUID();
    expect(
      usageRecordOf(call({ sandboxId: undefined, runId, purpose: "followups" })),
    ).toMatchObject({ kind: "followups", runId, sandboxId: undefined });
  });

  it("never records a server call whose purpose is no usage kind as eval or run (KOBE-391)", () => {
    // A purpose the protocol may gain before `run_usage.kind` does (a made-up `memory_future` here).
    const unknown = call({ sandboxId: undefined, purpose: "memory_future" as never });
    expect(usageRecordOf(unknown)).toBeUndefined();
    expect(usageRecordOf({ ...unknown, eval: true })).toBeUndefined();
  });
});

describe("DbUsageSink: a purpose that is no usage kind (KOBE-391)", () => {
  it("drops the row and logs an error instead of writing it as eval or run", async () => {
    const errors: unknown[] = [];
    const log = pino(
      { level: "error" },
      { write: (line: string) => errors.push(JSON.parse(line)) },
    );
    const writes: ModelUsageRecord[][] = [];
    const sink = new DbUsageSink({
      logger: log,
      flushMs: 60_000,
      write: async (rows) => {
        writes.push([...rows]);
        return rows.length;
      },
    });
    sink.record(call({ sandboxId: undefined, purpose: "memory_future" as never, eval: true }));
    expect(sink.pending).toBe(0);
    await sink.flush();
    expect(writes).toEqual([]);
    expect(errors).toEqual([
      expect.objectContaining({
        purpose: "memory_future",
        msg: expect.stringContaining("dropped"),
      }),
    ]);
    await sink.close();
  });
});

describe("DbUsageSink", () => {
  it("writes one batch per team and retries only the team whose write failed", async () => {
    const writes: ModelUsageRecord[][] = [];
    const failing = randomUUID();
    let failures = 1;
    const sink = new DbUsageSink({
      logger,
      flushMs: 60_000,
      write: async (records) => {
        if (records[0]?.teamId === failing && failures-- > 0) throw new Error("db down");
        writes.push([...records]);
        return records.length;
      },
    });
    const ok = randomUUID();
    sink.record(call({ teamId: ok }));
    sink.record(call({ teamId: failing }));
    sink.record(call({ teamId: ok }));
    await sink.flush();
    expect(writes.map((w) => [w[0]?.teamId, w.length])).toEqual([[ok, 2]]);
    expect(sink.pending).toBe(1);
    await sink.close();
    expect(writes.map((w) => [w[0]?.teamId, w.length])).toEqual([
      [ok, 2],
      [failing, 1],
    ]);
  });

  it("retries a failed batch row by row, so one bad row does not sink its team's others", async () => {
    const writes: ModelUsageRecord[][] = [];
    const team = randomUUID();
    const bad = randomUUID();
    const sink = new DbUsageSink({
      logger,
      flushMs: 60_000,
      maxAttempts: 2,
      write: async (records) => {
        if (records.some((r) => r.userId === bad)) throw new Error("foreign key");
        writes.push([...records]);
        return records.length;
      },
    });
    sink.record(call({ teamId: team }));
    sink.record(call({ teamId: team, userId: bad }));
    await sink.flush();
    expect(writes).toEqual([]);
    await sink.flush();
    expect(writes.map((w) => w.length)).toEqual([1]);
    await sink.flush();
    expect(sink.pending).toBe(0);
    await sink.close();
  });

  it("gives up on a record after its attempts and bounds the queue", async () => {
    const sink = new DbUsageSink({
      logger,
      flushMs: 60_000,
      maxQueue: 3,
      maxAttempts: 2,
      write: async () => {
        throw new Error("db down");
      },
    });
    for (let i = 0; i < 5; i++) sink.record(call());
    expect(sink.pending).toBe(3);
    await sink.flush();
    await sink.flush();
    expect(sink.pending).toBe(0);
    await sink.close();
  });

  it("retries once on close and logs only a count of what stays unwritten", async () => {
    const errors: unknown[] = [];
    let attempts = 0;
    const sink = new DbUsageSink({
      logger: { info: () => undefined, error: (o: unknown) => errors.push(o) } as never,
      flushMs: 60_000,
      write: async () => {
        attempts++;
        if (attempts === 1) throw new Error("db down");
        return 1;
      },
    });
    sink.record(call());
    await sink.close();
    expect(sink.pending).toBe(0);
    const stuck = new DbUsageSink({
      logger: { info: () => undefined, error: (o: unknown) => errors.push(o) } as never,
      flushMs: 60_000,
      write: async () => {
        throw new Error("db down");
      },
    });
    stuck.record(call());
    await stuck.close();
    expect(errors).toContainEqual({ pending: 1 });
  });

  it("gives each recorded call its own id, kept across retries", () => {
    const a = usageRecordOf(call());
    const b = usageRecordOf(call());
    expect(a?.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(a?.id).not.toBe(b?.id);
  });
});
