import { afterEach, describe, expect, it, vi } from "vitest";
import type { KaijuEvent } from "@kaiju/protocol";
import { SseReader } from "../testing/sse.js";
import type { HubSubscriber, RunEventHub } from "./hub.js";
import { PAGE_MAX_ROWS, type Page } from "./read.js";
import {
  createRunEventStream,
  type RunEventStreamInput,
  type StreamEndReason,
  type StreamTimings,
} from "./stream.js";
import { SERVER_CALL_EPILOGUE_MAX_MS } from "@kaiju/protocol";

const RUN = "0b6f0d4e-5a3c-4d8e-9a43-5f7b0f2d1c11";

/** In-memory run log standing in for Postgres. */
class FakeLog {
  events: KaijuEvent[] = [];
  ended = false;
  compacted = false;
  exists = true;
  reads = 0;
  allowed = true;
  failNextRead = false;

  append(n: number, terminal = false): void {
    for (let i = 0; i < n; i++) {
      const seq = this.events.length + 1;
      const last = terminal && i === n - 1;
      this.events.push(
        (last
          ? {
              run_id: RUN,
              seq,
              ts: new Date().toISOString(),
              type: "run.completed",
              payload: { leaf_entry_id: null },
            }
          : {
              run_id: RUN,
              seq,
              ts: new Date().toISOString(),
              type: "text.delta",
              payload: { message_id: "m", content_index: 0, delta: String(seq) },
            }) as KaijuEvent,
      );
    }
    if (terminal) this.ended = true;
  }

  /** `run.completed` announcing an epilogue (KOBE-234), `ageMs` after it was written. */
  completeWithEpilogue(ageMs = 0): void {
    this.events.push({
      run_id: RUN,
      seq: this.events.length + 1,
      ts: new Date(Date.now() - ageMs).toISOString(),
      type: "run.completed",
      payload: { leaf_entry_id: null, epilogue: ["title"] },
    } as KaijuEvent);
    this.ended = true;
  }

  titled(): void {
    this.events.push({
      run_id: RUN,
      seq: this.events.length + 1,
      ts: new Date().toISOString(),
      type: "thread.updated",
      payload: { thread_id: RUN, title: "Revenue" },
    } as KaijuEvent);
  }

  source = {
    read: async (after: number): Promise<Page> => {
      this.reads += 1;
      if (this.failNextRead) {
        this.failNextRead = false;
        throw new Error("db hiccup");
      }
      if (!this.exists) return { run: null, events: [] };
      return {
        run: { ended: this.ended, compacted: this.compacted, lastSeq: this.events.length },
        events: this.events.filter((e) => e.seq > after).slice(0, PAGE_MAX_ROWS),
      };
    },
    revalidate: async () => this.allowed,
  };
}

class FakeHub implements RunEventHub {
  subs = new Set<HubSubscriber>();
  state = "listening" as const;
  get size() {
    return this.subs.size;
  }
  subscribe(_runId: string, s: HubSubscriber) {
    this.subs.add(s);
    return () => this.subs.delete(s);
  }
  subscribeWorkspace() {
    return () => undefined;
  }
  subscribeSkillDraft() {
    return () => undefined;
  }
  subscribeAgentDraft() {
    return () => undefined;
  }
  acquireWorkspaceSlot() {
    return () => undefined;
  }
  acquireSlot() {
    return () => undefined;
  }
  hint(seq: number) {
    for (const s of this.subs) s.hint(seq);
  }
  accessChanged() {
    for (const s of this.subs) s.revalidate?.();
  }
  async close() {
    for (const s of this.subs) s.close();
  }
}

const FAST: Partial<StreamTimings> = {
  keepaliveMs: 20,
  safetyReadMs: 20,
  stallTimeoutMs: 200,
  revalidateMs: 50,
};

function open(
  log: FakeLog,
  hub: FakeHub,
  cursor = 0,
  timings = FAST,
  epilogue?: RunEventStreamInput["epilogue"],
) {
  const ends: StreamEndReason[] = [];
  const body = createRunEventStream({
    runId: RUN,
    cursor,
    source: log.source,
    hub,
    timings,
    onEnd: (r) => ends.push(r),
    ...(epilogue ? { epilogue } : {}),
  });
  return { reader: new SseReader(body), ends };
}

/**
 * Reads keep-alives until the stream has re-read the log at least once more, still open: the
 * condition a fixed sleep stood for (KOBE-724). A re-read of an ended run whose epilogue window
 * had closed would have ended the stream instead.
 */
async function stillOpenAfterReread(reader: SseReader, log: FakeLog): Promise<void> {
  const reads = log.reads;
  for (let i = 0; i < 100 && log.reads <= reads; i++)
    expect((await reader.next())?.comment).toBe("keepalive");
  expect(log.reads).toBeGreaterThan(reads);
}

const seqs = (events: KaijuEvent[]) => events.map((e) => e.seq);
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

afterEach(() => vi.useRealTimers());

describe("run event stream", () => {
  it("starts with retry, replays after the cursor, streams live and closes after the terminal event", async () => {
    const log = new FakeLog();
    const hub = new FakeHub();
    log.append(5);
    const { reader, ends } = open(log, hub, 2);
    expect((await reader.next())?.retry).toBe(2_000);
    const first = await reader.next();
    expect(first?.id).toBe("3");
    expect(first?.event).toBe("text.delta");
    expect((await reader.nextEvent())?.seq).toBe(4);
    expect((await reader.nextEvent())?.seq).toBe(5);
    log.append(3, true);
    hub.hint(8);
    expect(seqs(await reader.rest())).toEqual([6, 7, 8]);
    expect(ends).toEqual(["terminal"]);
    expect(hub.size).toBe(0);
  });

  describe("epilogue (KOBE-234/219 ac-6)", () => {
    it("stays open after run.completed that announces a title, until thread.updated", async () => {
      const log = new FakeLog();
      const hub = new FakeHub();
      log.append(2);
      log.completeWithEpilogue();
      const { reader, ends } = open(log, hub);
      expect((await reader.nextEvent())?.seq).toBe(1);
      expect((await reader.nextEvent())?.seq).toBe(2);
      expect((await reader.nextEvent())?.type).toBe("run.completed");
      await stillOpenAfterReread(reader, log);
      expect(ends).toEqual([]);
      log.titled();
      hub.hint(4);
      const rest = await reader.rest();
      expect(rest.map((e) => e.type)).toEqual(["thread.updated"]);
      expect(ends).toEqual(["terminal"]);
      expect(hub.size).toBe(0);
    });

    it("ends when the window closes without the announced event", async () => {
      const log = new FakeLog();
      log.completeWithEpilogue(SERVER_CALL_EPILOGUE_MAX_MS - 100);
      const { reader, ends } = open(log, new FakeHub());
      expect((await reader.rest()).map((e) => e.type)).toEqual(["run.completed"]);
      expect(ends).toEqual(["terminal"]);
    });

    it("ends at once when the epilogue is already delivered in the replay", async () => {
      const log = new FakeLog();
      log.completeWithEpilogue();
      log.titled();
      const { reader, ends } = open(log, new FakeHub(), 0, { ...FAST, keepaliveMs: 10_000 });
      expect((await reader.rest()).map((e) => e.type)).toEqual(["run.completed", "thread.updated"]);
      expect(ends).toEqual(["terminal"]);
    });

    it("a reconnect after run.completed waits for the epilogue it was told about", async () => {
      const log = new FakeLog();
      const hub = new FakeHub();
      log.completeWithEpilogue();
      const completedAtMs = Date.parse(log.events[0]?.ts ?? "");
      const { reader, ends } = open(log, hub, 1, FAST, {
        purposes: ["title"],
        written: new Set(),
        completedAtMs,
      });
      expect((await reader.next())?.retry).toBe(2_000);
      await stillOpenAfterReread(reader, log);
      expect(ends).toEqual([]);
      log.titled();
      hub.hint(2);
      expect((await reader.rest()).map((e) => e.type)).toEqual(["thread.updated"]);
      expect(ends).toEqual(["terminal"]);
    });

    it("a run.completed without an epilogue still ends the stream", async () => {
      const log = new FakeLog();
      log.append(1, true);
      const { reader, ends } = open(log, new FakeHub());
      expect((await reader.rest()).map((e) => e.type)).toEqual(["run.completed"]);
      expect(ends).toEqual(["terminal"]);
    });
  });

  it("pages through long backlogs gaplessly", async () => {
    const log = new FakeLog();
    log.append(PAGE_MAX_ROWS * 3 + 7, true);
    const { reader } = open(log, new FakeHub());
    expect(seqs(await reader.rest())).toEqual(range(1, PAGE_MAX_ROWS * 3 + 7));
  });

  it("closes an ended run once caught up even without a terminal event", async () => {
    const log = new FakeLog();
    log.append(2);
    log.ended = true;
    const { reader, ends } = open(log, new FakeHub());
    expect(seqs(await reader.rest())).toEqual([1, 2]);
    expect(ends).toEqual(["terminal"]);
  });

  it("sends keep-alives while idle and re-reads after safetyReadMs (lost hints still arrive)", async () => {
    const log = new FakeLog();
    const hub = new FakeHub();
    const { reader } = open(log, hub);
    await reader.next(); // retry
    expect((await reader.next())?.comment).toBe("keepalive");
    log.append(1); // no hint sent
    expect((await reader.nextEvent())?.seq).toBe(1);
    await reader.cancel();
  });

  it("re-reads a quiet run every quietReadMs, so a lost hint delays its final event by seconds (KOBE-979)", async () => {
    vi.useFakeTimers();
    const log = new FakeLog();
    const { reader, ends } = open(log, new FakeHub(), 0, {
      keepaliveMs: 60_000,
      safetyReadMs: 60_000,
      stallTimeoutMs: 120_000,
      quietReadMs: 3_000,
    });
    await reader.next(); // retry
    log.append(2, true); // the run ends; its hint is lost
    const rest = reader.rest();
    await vi.advanceTimersByTimeAsync(5_000); // within 1.5 x quietReadMs, far before safetyReadMs
    expect(seqs(await rest)).toEqual([1, 2]);
    expect(ends).toEqual(["terminal"]);
  });

  it("does not re-read before quietReadMs after a read", async () => {
    vi.useFakeTimers();
    const log = new FakeLog();
    const { reader } = open(log, new FakeHub(), 0, {
      keepaliveMs: 60_000,
      safetyReadMs: 60_000,
      stallTimeoutMs: 120_000,
      quietReadMs: 3_000,
    });
    await reader.next(); // retry
    const reads = log.reads;
    await vi.advanceTimersByTimeAsync(2_900);
    expect(log.reads).toBe(reads);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(log.reads).toBe(reads + 1);
    await reader.cancel();
  });

  it("does not query Postgres on keep-alive ticks before safetyReadMs", async () => {
    const log = new FakeLog();
    const { reader } = open(log, new FakeHub(), 0, { keepaliveMs: 10, safetyReadMs: 60_000 });
    await reader.next(); // retry
    for (let i = 0; i < 5; i++) expect((await reader.next())?.comment).toBe("keepalive");
    expect(log.reads).toBe(1); // the initial replay only
    await reader.cancel();
  });

  it("does not read ahead for a client that is not reading (Postgres is the buffer)", async () => {
    // KOBE-724: fake timers, so "no read ahead" is checked over a known number of ticks.
    vi.useFakeTimers();
    const log = new FakeLog();
    const hub = new FakeHub();
    const { reader, ends } = open(log, hub, 0, {
      keepaliveMs: 10,
      safetyReadMs: 10,
      stallTimeoutMs: 10_000,
    });
    await reader.next(); // retry consumed; one pull may run
    await vi.advanceTimersByTimeAsync(30);
    const readsBefore = log.reads;
    for (let i = 0; i < 100; i++) {
      log.append(10);
      hub.hint(log.events.length);
    }
    await vi.advanceTimersByTimeAsync(50);
    // At most one page was read for the chunk waiting in the queue; hints only set a flag.
    expect(log.reads - readsBefore).toBeLessThanOrEqual(1);
    const got: number[] = [];
    for (let i = 0; i < 60; i++) got.push((await reader.nextEvent())?.seq ?? -1);
    expect(got).toEqual(range(1, 60));
    await reader.cancel();
    expect(ends).toEqual(["client_closed"]);
  });

  it("errors the stream for a client that stops reading (slow consumer)", async () => {
    const log = new FakeLog();
    const hub = new FakeHub();
    log.append(PAGE_MAX_ROWS * 4);
    const { reader, ends } = open(log, hub, 0, { keepaliveMs: 10, stallTimeoutMs: 60 });
    await reader.next();
    await vi.waitFor(() => expect(ends).toEqual(["slow_consumer"]));
    expect(hub.size).toBe(0);
    await expect(
      (async () => {
        for (;;) if (!(await reader.next())) return;
      })(),
    ).rejects.toThrow("slow consumer");
  });

  it("ends when access is revoked", async () => {
    const log = new FakeLog();
    const { reader, ends } = open(log, new FakeHub());
    log.allowed = false;
    expect(await reader.rest()).toEqual([]);
    expect(ends).toEqual(["revoked"]);
  });

  it("rechecks access at once when the hub says the thread's access changed (KOBE-221)", async () => {
    const log = new FakeLog();
    const hub = new FakeHub();
    log.append(1);
    // Periodic revalidation far away: only the push can end the stream in time.
    const { reader, ends } = open(log, hub, 0, { ...FAST, revalidateMs: 60_000 });
    expect((await reader.nextEvent())?.seq).toBe(1);
    log.allowed = false;
    hub.accessChanged();
    // Ends well inside the test's timeout, long before the periodic recheck could.
    expect(await reader.rest()).toEqual([]);
    expect(ends).toEqual(["revoked"]);
  });

  it("checks access once it is subscribed: a revoke before the subscribe is not missed (KOBE-221)", async () => {
    const log = new FakeLog();
    log.append(3);
    // The route's check passed, then the share was revoked before the stream subscribed: that
    // hint reached nobody, and the periodic recheck is a minute away.
    log.allowed = false;
    const { reader, ends } = open(log, new FakeHub(), 0, { ...FAST, revalidateMs: 60_000 });
    expect(await reader.rest()).toEqual([]);
    expect(ends).toEqual(["revoked"]);
  });

  it("sends nothing a read returned when an access hint arrived during it (KOBE-221)", async () => {
    const log = new FakeLog();
    const hub = new FakeHub();
    log.append(1);
    const { reader, ends } = open(log, hub, 0, { ...FAST, revalidateMs: 60_000 });
    expect((await reader.nextEvent())?.seq).toBe(1);
    // The next read hangs until released; the revoke's hint lands while it is in flight.
    let release: () => void = () => undefined;
    let inFlight = false;
    const read = log.source.read;
    log.source.read = async (after) => {
      inFlight = true;
      await new Promise<void>((r) => (release = r));
      log.source.read = read;
      return read(after);
    };
    log.append(2);
    hub.hint(3);
    await vi.waitFor(() => expect(inFlight).toBe(true));
    log.allowed = false;
    hub.accessChanged();
    release();
    expect(await reader.rest()).toEqual([]);
    expect(ends).toEqual(["revoked"]);
  });

  it("ends when the run disappears or is compacted", async () => {
    const log = new FakeLog();
    log.append(1);
    const a = open(log, new FakeHub());
    expect((await a.reader.nextEvent())?.seq).toBe(1);
    log.exists = false;
    expect(await a.reader.rest()).toEqual([]);
    expect(a.ends).toEqual(["gone"]);
  });

  it("closes cleanly on a read error so the client resumes", async () => {
    const log = new FakeLog();
    log.append(1);
    log.failNextRead = true;
    const { reader, ends } = open(log, new FakeHub());
    expect(await reader.rest()).toEqual([]);
    expect(ends).toEqual(["error"]);
  });

  it("closes on hub shutdown and cleans up exactly once", async () => {
    const log = new FakeLog();
    const hub = new FakeHub();
    const { reader, ends } = open(log, hub, 0, { keepaliveMs: 10_000 });
    await reader.next();
    const pending = reader.next();
    await hub.close();
    expect(await pending).toBeUndefined();
    await reader.cancel();
    expect(ends).toEqual(["shutdown"]);
  });

  it("never sends a seq twice when hints and reads interleave", async () => {
    const log = new FakeLog();
    const hub = new FakeHub();
    const { reader } = open(log, hub, 0, {
      keepaliveMs: 5,
      safetyReadMs: 5,
      stallTimeoutMs: 10_000,
    });
    const writer = (async () => {
      for (let i = 0; i < 40; i++) {
        log.append(1 + (i % 3));
        if (i % 2) hub.hint(log.events.length);
        await new Promise((r) => setImmediate(r)); // let reads and ticks interleave
      }
      log.append(1, true);
      hub.hint(log.events.length);
    })();
    const got = await reader.rest();
    await writer;
    expect(seqs(got)).toEqual(range(1, log.events.length));
  });
});
