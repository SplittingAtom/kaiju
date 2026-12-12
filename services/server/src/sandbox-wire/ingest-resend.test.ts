import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PiEventFrame } from "@kaiju/protocol/sandbox-wire";
import type { KaijuDb } from "@kaiju/db";
import { WIRE_DEFAULTS } from "./constants.js";
import type { IngestHost } from "./ingest.js";
import type { RunTranslator } from "./translate.js";

/**
 * KOBE-994: a batch write cut by a Postgres failover is retried with `resend`; the sandbox agent
 * ignores a `resend` it already served within its dedupe window (sandbox-agent
 * `wire/outbox.ts` RESEND_DEDUPE_MS). The ingest must keep asking until the frames come back, so
 * the run never stays `running` with its events stopped at the cut.
 */

const db = { down: false, writes: 0, failed: 0 };

vi.mock("../event-stream/append.js", () => ({
  MAX_APPEND_BATCH: 500,
  appendRunEventsInTx: vi.fn(),
  withAppendTx: vi.fn(() => {
    if (db.down) {
      db.failed += 1;
      return Promise.reject(Object.assign(new Error("terminating connection"), { code: "57P01" }));
    }
    db.writes += 1;
    return Promise.resolve(false);
  }),
}));

const { RunIngest } = await import("./ingest.js");

/** The agent's outbox as `wire/outbox.ts` serves `resend` (2 s dedupe per connection). */
const AGENT_DEDUPE_MS = 2_000;

class FakeAgent {
  readonly frames: PiEventFrame[] = [];
  #lastResend: { from: number; through: number; at: number } | undefined;
  served = 0;
  ignored = 0;
  ingest!: InstanceType<typeof RunIngest>;

  constructor(
    readonly runId: string,
    readonly threadId: string,
  ) {}

  emit(n: number): void {
    for (let i = 0; i < n; i += 1) {
      const seq = this.frames.length + 1;
      const frame = {
        v: 1,
        type: "pi.event",
        run_id: this.runId,
        thread_id: this.threadId,
        seq,
        event: { type: "tool_execution_start" },
      } as unknown as PiEventFrame;
      this.frames.push(frame);
      this.ingest.push(frame, 100);
    }
  }

  resend(from: number): void {
    const now = Date.now();
    const last = this.#lastResend;
    const through = this.frames.length;
    if (last && from >= last.from && from <= last.through && now - last.at < AGENT_DEDUPE_MS) {
      this.ignored += 1;
      return;
    }
    this.#lastResend = { from, through, at: now };
    this.served += 1;
    // Over the socket: the frames arrive after the current task.
    const frames = this.frames.filter((f) => f.seq >= from);
    queueMicrotask(() => {
      for (const f of frames) this.ingest.push(f, 100);
    });
  }
}

function setup(maxIngestFailures = 5) {
  const agent = new FakeAgent("run-1", "thread-1");
  const acks: number[] = [];
  const failed: unknown[] = [];
  const host: IngestHost = {
    sendAck: (_run, seq) => void acks.push(seq),
    sendResend: (_run, from) => agent.resend(from),
    sendError: () => undefined,
    fetchNewEntries: () => Promise.resolve(undefined),
    runEnded: () => undefined,
    limitExceeded: () => undefined,
    needsSync: () => undefined,
    failed: (err) => void failed.push(err),
    log: { warn: () => undefined, debug: () => undefined },
    metrics: { framesAccepted: 0, framesDuplicate: 0, gaps: 0, writes: 0 },
  };
  const translator: RunTranslator = {
    translate: () =>
      Promise.resolve({
        events: [{ type: "tool.call", payload: {} }],
        dropped: 0,
      } as unknown as Awaited<ReturnType<RunTranslator["translate"]>>),
    takeCompletedMessageId: () => undefined,
  };
  const ingest = new RunIngest({
    db: {} as KaijuDb,
    teamId: "team-1",
    runId: agent.runId,
    threadId: agent.threadId,
    cursor: 0,
    createTranslator: () => translator,
    host,
    tuning: { ...WIRE_DEFAULTS, batchWindowMs: 10, maxIngestFailures },
  });
  agent.ingest = ingest;
  return { agent, ingest, acks, failed };
}

describe("RunIngest after a database cut (KOBE-994)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    db.down = false;
    db.writes = 0;
    db.failed = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("resends after failed writes even when the agent ignores retries inside its dedupe window", async () => {
    const { agent, ingest, failed } = setup();
    agent.emit(2);
    await vi.advanceTimersByTimeAsync(50);
    expect(ingest.cursor).toBe(2);

    // The switchover: ~4.4 s without a primary. Pi keeps going for a moment, then the turn ends
    // and the agent goes quiet (it only sends again when asked).
    db.down = true;
    agent.emit(3);
    await vi.advanceTimersByTimeAsync(4_400);
    expect(db.failed).toBeGreaterThanOrEqual(2);
    expect(agent.ignored).toBeGreaterThan(0); // what stalled the KOBE-967 runs
    db.down = false;

    await vi.advanceTimersByTimeAsync(60_000);
    expect(ingest.cursor).toBe(5);
    expect(failed).toEqual([]);
  });

  it("drops the connection (the agent resumes from the durable cursor) when resends stay unanswered", async () => {
    const { agent, ingest, failed } = setup();
    agent.emit(1);
    await vi.advanceTimersByTimeAsync(50);
    db.down = true;
    agent.emit(1);
    await vi.advanceTimersByTimeAsync(100);
    db.down = false;
    // The agent no longer answers (its socket is half-open, say).
    agent.resend = () => undefined;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(ingest.cursor).toBe(1);
    expect(failed).toHaveLength(1);
  });

  it("asks nothing more once the frames are back, and nothing at all when nothing is owed", async () => {
    const { agent, ingest } = setup();
    agent.emit(3);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(ingest.cursor).toBe(3);
    expect(agent.served + agent.ignored).toBe(0);

    db.down = true;
    agent.emit(1);
    await vi.advanceTimersByTimeAsync(200);
    db.down = false;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ingest.cursor).toBe(4);
    const asked = agent.served + agent.ignored;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(agent.served + agent.ignored).toBe(asked);
  });

  it("close() stops the retries", async () => {
    const { agent, ingest } = setup();
    agent.emit(1);
    await vi.advanceTimersByTimeAsync(50);
    db.down = true;
    agent.emit(1);
    await vi.advanceTimersByTimeAsync(100);
    ingest.close();
    const asked = agent.served + agent.ignored;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(agent.served + agent.ignored).toBe(asked);
  });
});
