import type { ServerCallPurpose } from "@kaiju/protocol";
import type { PiEventFrame, PiGetEntriesData } from "@kaiju/protocol/sandbox-wire";
import { sql, withTeam, type KaijuDb } from "@kaiju/db";
import {
  appendRunEventsInTx,
  MAX_APPEND_BATCH,
  withAppendTx,
  type NewRunEvent,
} from "../event-stream/append.js";
import type { WireTuning } from "./constants.js";
import { entryCommittedEvents, leafMovedEvents, mirrorEntriesInTx } from "./entries.js";
import { failureInfo } from "../runs/failure-codes.js";
import { bindUserEntry, keepRunPromptInTx, type KeepOutcome } from "../runs/run-prompt.js";
import { endRunInTx } from "./run-state.js";
import { recordSkillUsesInTx } from "../skills/usage.js";
import { claimAppResultsInTx } from "../apps/claim.js";
import type { RunTranslator } from "./translate.js";

/** What the ingest needs from its connection. */
export interface IngestHost {
  sendAck(runId: string, seq: number): void;
  sendResend(runId: string, fromSeq: number): void;
  sendError(code: "malformed_frame" | "run_not_active", message: string, ref?: string): void;
  /** New session entries of the thread (`get_entries since`), or undefined when unavailable. */
  fetchNewEntries(threadId: string): Promise<PiGetEntriesData | undefined>;
  /** The run ended (committed). `status` is what this ingest wrote, undefined if someone else ended it. */
  runEnded(runId: string, status: "completed" | "failed" | undefined): void;
  /** A storage cap was hit: fail and stop the run (it has not been ended yet). */
  limitExceeded(runId: string, limit: "run_events" | "run_bytes" | "thread_entries"): void;
  /** Entries could not be mirrored at run end: sync the thread before its next run. */
  needsSync(threadId: string): void;
  /** Writes keep failing: drop the connection (the agent resumes from the durable cursor). */
  failed(err: unknown): void;
  log: { warn(obj: object, msg: string): void; debug(obj: object, msg: string): void };
  readonly metrics: {
    framesAccepted: number;
    framesDuplicate: number;
    gaps: number;
    writes: number;
  };
}

export interface RunIngestOptions {
  readonly db: KaijuDb;
  readonly teamId: string;
  readonly runId: string;
  readonly threadId: string;
  /** Durable cursor (`runs.sandbox_seq`) when the lease was taken. */
  readonly cursor: number;
  /** Fresh translator state (recreated after a failed batch: resent frames are translated again). */
  readonly createTranslator: () => RunTranslator;
  readonly host: IngestHost;
  readonly tuning: WireTuning;
  /** Server calls `run.completed` may announce (KOBE-234/219); default none. */
  readonly serverCalls?: readonly ServerCallPurpose[];
  /** Each translated frame's events as it is taken, with its time (KOBE-525 run latencies). */
  readonly onFrame?: (events: readonly NewRunEvent[], nowMs: number) => void;
}

const SETTLE_SYNC_ATTEMPTS = 3;
/**
 * KOBE-994: after a `resend`, how long to wait for the frames before asking again (then the next
 * delay, the last one repeating). The agent ignores a `resend` it served within its 2 s dedupe
 * window (sandbox-agent `RESEND_DEDUPE_MS`), so a retry right after a failed write can be lost; a
 * run then stayed `running` with its events stopped at a database cut. Every delay is above that
 * window. After `maxIngestFailures` unanswered asks the connection is dropped and the agent
 * resumes from the durable cursor (`hello`).
 */
export const RESEND_WATCH_MS = [2_500, 5_000, 10_000, 20_000, 30_000] as const;
/** Reads of Pi's entries for an ended run's prompt (KOBE-290). */
const LATE_PROMPT_READS = 3;

export class LimitExceeded extends Error {
  constructor(readonly limit: "run_events" | "run_bytes" | "thread_entries") {
    super(`sandbox storage limit: ${limit}`);
  }
}

class CursorConflict extends Error {
  constructor(
    readonly cursor: number,
    readonly active: boolean,
  ) {
    super("sandbox cursor conflict");
  }
}

interface Queued {
  readonly frame: PiEventFrame;
  readonly bytes: number;
}

const DELTAS = new Set(["text.delta", "reasoning.delta"]);

/** Concatenates adjacent deltas of the same message part (order otherwise unchanged). */
export function coalesceDeltas(events: readonly NewRunEvent[], maxChars = 16_384): NewRunEvent[] {
  const out: NewRunEvent[] = [];
  for (const event of events) {
    const prev = out[out.length - 1];
    if (prev && DELTAS.has(event.type) && prev.type === event.type) {
      const a = prev.payload as { message_id: string; content_index: number; delta: string };
      const b = event.payload as { message_id: string; content_index: number; delta: string };
      if (
        a.message_id === b.message_id &&
        a.content_index === b.content_index &&
        a.delta.length + b.delta.length <= maxChars
      ) {
        out[out.length - 1] = { type: prev.type, payload: { ...a, delta: a.delta + b.delta } };
        continue;
      }
    }
    out.push(event);
  }
  return out;
}

/**
 * Accepts one run's `pi.event` frames in seq order (sandbox-wire/connection.ts "Delivery and
 * resume"). Frames are translated, coalesced for up to `batchWindowMs`, and committed in ONE
 * transaction per batch that advances the durable cursor by compare-and-set
 * (`sandbox_seq = last WHERE sandbox_seq = first - 1`, a batch generalisation of the per-frame
 * statement) together with the appended `run_events` and mirrored `thread_entries`; the cumulative
 * `ack` goes out only after commit. Duplicates (seq ≤ cursor) are dropped and acked; a gap is
 * dropped and answered with `resend` from the next expected seq. Memory is bounded: past
 * `runQueueMaxBytes` frames are dropped and fetched again with `resend` once the queue drains, so a
 * fast sandbox never makes the server buffer without limit and the socket is never paused (command
 * results must still get through while a batch waits for `get_entries`).
 */
export class RunIngest {
  readonly #o: RunIngestOptions;
  readonly #maxBytes: number;
  #cursor: number;
  #next: number;
  #queue: Queued[] = [];
  #queuedBytes = 0;
  #starvedFrom: number | undefined;
  #lastResend: { from: number; at: number } | undefined;
  #working = false;
  #wake: (() => void) | undefined;
  #closed = false;
  #ended = false;
  #failures = 0;
  /** Waits for the frames of the last `resend` (KOBE-994). */
  #watch: ReturnType<typeof setTimeout> | undefined;
  #unanswered = 0;
  #translator: RunTranslator;

  constructor(options: RunIngestOptions) {
    this.#o = options;
    this.#translator = options.createTranslator();
    this.#maxBytes = options.tuning.runQueueMaxBytes;
    this.#cursor = options.cursor;
    this.#next = options.cursor + 1;
  }

  get cursor(): number {
    return this.#cursor;
  }

  get queued(): number {
    return this.#queue.length;
  }

  get ended(): boolean {
    return this.#ended;
  }

  /** Synchronous: called in frame arrival order. */
  push(frame: PiEventFrame, bytes: number): void {
    const host = this.#o.host;
    if (this.#closed) return;
    if (frame.seq < this.#next) {
      host.metrics.framesDuplicate += 1;
      if (frame.seq <= this.#cursor) host.sendAck(this.#o.runId, this.#cursor);
      return; // queued or in flight: acked when committed
    }
    if (frame.seq > this.#next || this.#starvedFrom !== undefined) {
      if (this.#starvedFrom === undefined) {
        host.metrics.gaps += 1;
        this.#requestResend(this.#next);
      }
      return;
    }
    // An empty queue always takes the next frame (a single frame may exceed the cap).
    if (this.#queue.length > 0 && this.#queuedBytes + bytes > this.#maxBytes) {
      this.#starvedFrom = this.#next; // resent once the queue drains
      return;
    }
    host.metrics.framesAccepted += 1;
    this.#answered();
    this.#queue.push({ frame, bytes });
    this.#queuedBytes += bytes;
    this.#next = frame.seq + 1;
    this.#wake?.();
    if (!this.#working) this.#start();
  }

  #start(): void {
    this.#working = true;
    // Nothing may reject unhandled out of a WebSocket handler: any failure is a failed batch.
    this.#work().catch((err: unknown) => {
      this.#working = false;
      this.#recover(err, this.#cursor);
    });
  }

  close(): void {
    this.#closed = true;
    this.#answered();
    this.#queue = [];
    this.#queuedBytes = 0;
    this.#wake?.();
  }

  /** `force` for retries: a deduped retry could stall a run that has gone quiet. */
  #requestResend(from: number, force = false): void {
    const now = Date.now();
    // The agent re-sends everything after `from`; every later frame of the gap would ask again.
    const recent =
      this.#lastResend && this.#lastResend.from === from && now - this.#lastResend.at < 1_000;
    if (recent && !force) return;
    this.#lastResend = { from, at: now };
    this.#o.host.sendResend(this.#o.runId, from);
    this.#armWatch();
  }

  /** Frames are flowing again (or the ingest is closed): nothing is owed any more. */
  #answered(): void {
    if (this.#watch !== undefined) clearTimeout(this.#watch);
    this.#watch = undefined;
    this.#unanswered = 0;
  }

  /**
   * Asks again when the frames of a `resend` don't come (KOBE-994): the agent may have ignored it
   * as a duplicate, or it was lost. Gives up by dropping the connection; the agent then resumes
   * the run from the durable cursor. The whole connection is the unit on purpose: the protocol's
   * only resume is `hello` on a new connection (no per-run resume frame), it is what a run's
   * `maxIngestFailures` write failures already do, and an agent that leaves one run's `resend`
   * unanswered for over a minute is not one to keep the other runs on either.
   */
  #armWatch(): void {
    if (this.#watch !== undefined || this.#closed || this.#ended) return;
    const delay = RESEND_WATCH_MS[Math.min(this.#unanswered, RESEND_WATCH_MS.length - 1)];
    this.#watch = setTimeout(() => {
      this.#watch = undefined;
      if (this.#closed || this.#ended) return;
      // A write is still in flight: it may fail and ask again itself, or succeed while frames are
      // still owed; look again later without counting this as unanswered.
      if (this.#working || this.#queue.length > 0) {
        this.#armWatch();
        return;
      }
      const { host, runId, tuning } = this.#o;
      this.#unanswered += 1;
      if (this.#unanswered >= tuning.maxIngestFailures) {
        host.log.warn(
          { run_id: runId, from: this.#next },
          "resend not answered: dropping the wire",
        );
        host.failed(new Error("the sandbox did not answer resend"));
        return;
      }
      host.log.warn(
        { run_id: runId, from: this.#next, unanswered: this.#unanswered },
        "resend not answered: asking again",
      );
      this.#requestResend(this.#next, true);
    }, delay);
    this.#watch.unref();
  }

  #takeOne(): Queued | undefined {
    const item = this.#queue.shift();
    if (item) this.#queuedBytes -= item.bytes;
    return item;
  }

  /** Waits for a frame or the window to pass, whichever is first. */
  #waitForMore(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      timer.unref();
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.#wake = done;
    });
  }

  async #work(): Promise<void> {
    const { tuning, host } = this.#o;
    try {
      let frames: number[] = [];
      let events: NewRunEvent[] = [];
      let windowEnds = 0;
      while (!this.#closed && !this.#ended) {
        if (this.#queue.length === 0) {
          if (frames.length === 0) break;
          const left = windowEnds - Date.now();
          if (left > 0) {
            await this.#waitForMore(left);
            this.#wake = undefined;
            if (this.#queue.length > 0) continue;
          }
          await this.#flush(frames, events, false, false);
          frames = [];
          events = [];
          continue;
        }
        const item = this.#takeOne();
        if (!item) continue;
        if (frames.length === 0) windowEnds = Date.now() + tuning.batchWindowMs;
        const t = await this.#translator.translate(item.frame.seq, item.frame.event);
        if (t.invalid !== undefined) host.sendError("malformed_frame", t.invalid, "pi.event");
        if (t.dropped > 0) host.log.debug({ run_id: this.#o.runId }, "dropped invalid Pi output");
        this.#o.onFrame?.(t.events, Date.now());
        frames.push(item.frame.seq);
        events.push(...t.events);
        const prompt =
          t.syncEntries ||
          t.settled ||
          frames.length >= tuning.batchMaxFrames ||
          events.length >= 2 * MAX_APPEND_BATCH ||
          t.events.some((e) => !DELTAS.has(e.type));
        if (prompt) {
          const sync = t.syncEntries || (t.settled && t.noEntries !== true);
          await this.#flush(frames, events, sync, t.settled, t.failure);
          frames = [];
          events = [];
        }
      }
    } finally {
      this.#working = false;
      this.#wake = undefined;
    }
    if (
      !this.#closed &&
      !this.#ended &&
      this.#queue.length === 0 &&
      this.#starvedFrom !== undefined
    ) {
      this.#starvedFrom = undefined;
      this.#requestResend(this.#next, true);
    }
  }

  async #flush(
    frames: number[],
    events: NewRunEvent[],
    sync: boolean,
    settled: boolean,
    failure?: string,
  ) {
    const { db, teamId, runId, threadId, host } = this.#o;
    const translator = this.#translator;
    const first = frames[0];
    const last = frames[frames.length - 1];
    if (first === undefined || last === undefined) return;
    let fetched: { readonly entries?: PiGetEntriesData; readonly lost: boolean } | undefined;
    try {
      // Network I/O (get_entries) before the transaction, never inside it (KOBE-29/31).
      fetched = sync ? await this.#fetchEntries(settled) : undefined;
      const entries = fetched?.entries;
      // KOBE-258: a run whose entries could not be saved never ends completed (a model failure
      // is still the reason shown: it is why the run went wrong).
      const end = failure ?? (settled && fetched?.lost === true ? "entries_not_saved" : undefined);
      const { runMaxEvents, runMaxBytes, threadMaxEntries } = this.#o.tuning;
      const ended = await withAppendTx(db, teamId, async (tx) => {
        const touchesThread = entries !== undefined || settled;
        if (touchesThread) {
          // Thread before run (KOBE-29 lock order): mirroring and ending both write the thread.
          await tx.execute(sql`
            SELECT 1 FROM threads WHERE team_id = ${teamId} AND id = ${threadId} FOR NO KEY UPDATE`);
        }
        const committed: NewRunEvent[] = [];
        let mirroredBytes = 0;
        if (entries !== undefined) {
          const mirrored = await mirrorEntriesInTx(tx, teamId, threadId, entries, threadMaxEntries);
          if (mirrored.capped) throw new LimitExceeded("thread_entries");
          mirroredBytes = mirrored.bytes;
          if (mirrored.orphans > 0 || mirrored.reserved > 0) {
            host.log.warn(
              { run_id: runId, orphans: mirrored.orphans, reserved: mirrored.reserved },
              "entries with unknown parents or server-only ids skipped",
            );
          }
          committed.push(
            ...entryCommittedEvents(mirrored.inserted, () => translator.takeCompletedMessageId()),
            ...leafMovedEvents(threadId, mirrored.leafMovedTo),
          );
        }
        const all = coalesceDeltas([...events, ...committed]);
        const bytes =
          mirroredBytes +
          all.reduce((n, e) => n + Buffer.byteLength(JSON.stringify(e.payload), "utf8"), 0);
        const cas = await tx.execute<{ last_seq: number; sandbox_bytes: number }>(sql`
          UPDATE runs SET sandbox_seq = ${last}, sandbox_bytes = sandbox_bytes + ${bytes}
           WHERE team_id = ${teamId} AND id = ${runId} AND sandbox_seq = ${first - 1}
             AND status IN ('running', 'waiting_approval')
          RETURNING last_seq, sandbox_bytes`);
        const counters = cas.rows[0];
        if (cas.rowCount !== 1 || !counters) {
          const now = await tx.execute<{ sandbox_seq: number; status: string }>(sql`
            SELECT sandbox_seq, status FROM runs WHERE team_id = ${teamId} AND id = ${runId}`);
          const row = now.rows[0];
          throw new CursorConflict(
            row?.sandbox_seq ?? 0,
            row?.status === "running" || row?.status === "waiting_approval",
          );
        }
        // Room is kept for the terminal event, so a run at its cap can still end visibly.
        if (counters.last_seq + all.length + 1 > runMaxEvents)
          throw new LimitExceeded("run_events");
        if (Number(counters.sandbox_bytes) > runMaxBytes) throw new LimitExceeded("run_bytes");
        // KOBE-438: MCP Apps results mcp-proxy stored for this run's calls get their marker.
        const marked = await claimAppResultsInTx(tx, teamId, runId, all);
        for (let i = 0; i < marked.length; i += MAX_APPEND_BATCH) {
          await appendRunEventsInTx(tx, teamId, runId, marked.slice(i, i + MAX_APPEND_BATCH));
        }
        // KOBE-297: a successful read of one of the run's SKILL.md files is a skill use.
        await recordSkillUsesInTx(tx, teamId, runId, events);
        if (settled) {
          // The last model call failed (KOBE-41) or was cut off (KOBE-258), or the run's entries
          // were not saved: the run fails with the server's own message.
          const outcome =
            end === undefined
              ? ({ status: "completed" } as const)
              : ({ status: "failed", error: failureInfo(end, "model_error") } as const);
          const calls = this.#o.serverCalls ?? [];
          return (await endRunInTx(tx, teamId, runId, outcome, undefined, undefined, calls)).ended;
        }
        return false;
      });
      host.metrics.writes += 1;
      this.#failures = 0;
      this.#cursor = last;
      host.sendAck(runId, last);
      if (settled) {
        this.#ended = true;
        host.runEnded(runId, ended ? (end === undefined ? "completed" : "failed") : undefined);
      }
    } catch (err) {
      // The prompt is kept (or refused) before the late frames are acked: an ack means done.
      if (err instanceof CursorConflict && !err.active)
        await this.#keepLatePrompt(fetched?.entries);
      this.#recover(err, last);
    }
  }

  /**
   * The first batch after the run ended elsewhere (Stop, a failed or timed-out start, a budget
   * stop) was refused. If the run's prompt was never mirrored, Pi's entry is kept from Pi's
   * entries (the batch's, else read now), checked against the run (`findRunPrompt`); nothing else
   * of the batch is (KOBE-290). Awaited before the batch is acked. Pi writes the prompt right after
   * `agent_start`, so when Pi's entries hold nothing of the run yet, a few more reads follow in the
   * background (the ingest itself has ended).
   */
  async #keepLatePrompt(read: PiGetEntriesData | undefined): Promise<void> {
    const { db, teamId, runId, threadId, host } = this.#o;
    try {
      // Usually mirrored already (Pi announced it while the run was active): no sandbox round trip.
      if ((await withTeam(db, teamId, (tx) => bindUserEntry(tx, teamId, runId))) !== null) return;
      const entries = read ?? (await host.fetchNewEntries(threadId));
      if (entries === undefined || (await this.#keepFrom(entries)) !== "absent") return;
      void this.#keepLater();
    } catch (err) {
      host.log.warn({ err, run_id: runId }, "could not keep the prompt of an ended run");
    }
  }

  async #keepFrom(entries: PiGetEntriesData): Promise<KeepOutcome> {
    const { db, teamId, runId, tuning } = this.#o;
    const source = { kind: "pi", entries, otherwise: "nothing" } as const;
    const kept = await withTeam(db, teamId, (tx) =>
      keepRunPromptInTx(tx, teamId, runId, source, {
        leaf: "if_latest",
        maxEntries: tuning.threadMaxEntries,
        maxBytes: tuning.runMaxBytes,
      }),
    );
    return kept.outcome;
  }

  /** The later reads of {@link #keepLatePrompt}, while Pi's entries hold nothing of the run. */
  async #keepLater(): Promise<void> {
    const { runId, threadId, host } = this.#o;
    try {
      for (let attempt = 1; attempt < LATE_PROMPT_READS; attempt += 1) {
        await new Promise((r) => setTimeout(r, 250 * 2 ** attempt));
        const entries = await host.fetchNewEntries(threadId);
        if (entries === undefined || (await this.#keepFrom(entries)) !== "absent") return;
      }
    } catch (err) {
      host.log.warn({ err, run_id: runId }, "could not keep the prompt of an ended run");
    }
  }

  /**
   * Entries for a sync. Before the run completes a failed fetch is retried; if it still fails the
   * thread is flagged so its next run starts with a full sync (Pi keeps the entries and
   * `get_entries since` fetches them later), and `lost` fails the run (KOBE-258: it must not look
   * completed while its messages are missing from the conversation).
   */
  async #fetchEntries(
    settling: boolean,
  ): Promise<{ readonly entries?: PiGetEntriesData; readonly lost: boolean }> {
    const { host, threadId, runId } = this.#o;
    const attempts = settling ? SETTLE_SYNC_ATTEMPTS : 1;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const entries = await host.fetchNewEntries(threadId);
      if (entries !== undefined) return { entries, lost: false };
      // The connection closed: no retry here, and a run ending now has its entries missing.
      if (this.#closed) break;
      if (attempt < attempts) await new Promise((r) => setTimeout(r, 250 * 2 ** attempt));
    }
    if (!settling) return { lost: false };
    host.log.warn({ run_id: runId, thread_id: threadId }, "entries not mirrored at run end");
    host.needsSync(threadId);
    return { lost: true };
  }

  #recover(err: unknown, last: number): void {
    const { host, runId } = this.#o;
    const received = this.#next - 1;
    if (err instanceof LimitExceeded) {
      // Nothing of the batch was stored. The run fails and is stopped; frames are acked so the
      // agent can forget them.
      this.#ended = true;
      this.#queue = [];
      this.#queuedBytes = 0;
      host.sendAck(runId, last);
      host.limitExceeded(runId, err.limit);
      return;
    }
    this.#queue = [];
    this.#queuedBytes = 0;
    this.#starvedFrom = undefined;
    // The batch's translation (message ids, completed messages) was not committed.
    this.#translator = this.#o.createTranslator();
    if (err instanceof CursorConflict) {
      this.#cursor = err.cursor;
      this.#next = err.cursor + 1;
      if (!err.active) {
        // Ended elsewhere (Stop, sweep): late frames (the queued ones too) are acknowledged and
        // not executed.
        this.#ended = true;
        host.sendError("run_not_active", "the run has ended", "pi.event");
        host.sendAck(runId, Math.max(last, received));
        host.runEnded(runId, undefined);
        return;
      }
      if (last <= err.cursor) host.sendAck(runId, err.cursor);
      else this.#requestResend(this.#next);
      return;
    }
    this.#failures += 1;
    this.#next = this.#cursor + 1;
    host.log.warn({ err, run_id: runId, failures: this.#failures }, "sandbox ingest write failed");
    if (this.#failures >= this.#o.tuning.maxIngestFailures) {
      host.failed(err);
      return;
    }
    const retry = setTimeout(
      () => {
        if (!this.#closed && !this.#ended) this.#requestResend(this.#next, true);
      },
      250 * 2 ** this.#failures,
    );
    retry.unref();
  }
}
