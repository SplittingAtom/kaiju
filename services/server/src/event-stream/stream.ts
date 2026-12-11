import {
  epilogueOpen,
  formatSseEvent,
  formatSseRetry,
  isKaijuEventType,
  isTerminalEventType,
  SERVER_CALL_EPILOGUE_MAX_MS,
  serverCallPurposeSchema,
  SSE_KEEPALIVE_FRAME,
  SSE_KEEPALIVE_MS,
  SSE_RETRY_MS,
  type KaijuEvent,
  type KaijuEventType,
  type ServerCallPurpose,
} from "@kaiju/protocol";
import { logger as rootLogger } from "../logger.js";
import type { HubSubscriber, RunEventHub } from "./hub.js";
import type { Page, RunState } from "./read.js";

export interface StreamTimings {
  /** `: keepalive` cadence; also the granularity of the stall, safety-read and revalidation checks. */
  readonly keepaliveMs: number;
  /**
   * A stream that has not read Postgres for this long re-reads once (safety net for a hint lost
   * while the LISTEN connection looked healthy; the hub's ping bounds that window anyway).
   */
  readonly safetyReadMs: number;
  /**
   * Run streams only (KOBE-979): a stream that has not read Postgres for this long re-reads once,
   * checked every half of it. Hints go out after commit, so one can be lost (a server pod dying
   * between commit and send); a run stream lives only while its run is active or its epilogue
   * is open, so it re-reads a quiet run often enough that a lost hint, the final event's
   * included, costs seconds. The read is `seq > cursor` on one indexed run.
   */
  readonly quietReadMs: number;
  /** A client that has not taken the last chunk for this long is disconnected (it resumes later). */
  readonly stallTimeoutMs: number;
  /** How often a long-lived stream re-checks the session, membership and visibility. */
  readonly revalidateMs: number;
  /** `retry:` sent to EventSource at the start of every stream. */
  readonly retryMs: number;
}

export const STREAM_DEFAULTS: StreamTimings = {
  keepaliveMs: SSE_KEEPALIVE_MS,
  safetyReadMs: 60_000,
  quietReadMs: 3_000,
  stallTimeoutMs: 60_000,
  revalidateMs: 30_000,
  retryMs: SSE_RETRY_MS,
};

export interface StreamSource {
  /** Events after `after` plus the run's state (one snapshot), from Postgres. */
  read(after: number): Promise<Page>;
  /** Whether the caller may still watch the run (session live, still a member, still visible). */
  revalidate(): Promise<boolean>;
}

/**
 * An ended run's epilogue (KOBE-234): what its `run.completed` announced, which epilogue events
 * were already written, and when it completed (database clock).
 */
export interface EpilogueState {
  readonly purposes: readonly ServerCallPurpose[];
  readonly written: ReadonlySet<KaijuEventType>;
  readonly completedAtMs: number;
}

/** The epilogue a `run.completed` announces, or undefined when none. */
export function announcedEpilogue(event: KaijuEvent): EpilogueState | undefined {
  if (event.type !== "run.completed") return undefined;
  const raw = (event.payload as { epilogue?: unknown }).epilogue;
  const purposes = Array.isArray(raw)
    ? raw.flatMap((p) => {
        const parsed = serverCallPurposeSchema.safeParse(p);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
  if (purposes.length === 0) return undefined;
  return { purposes, written: new Set(), completedAtMs: Date.parse(event.ts) };
}

/** An epilogue being waited for: what was announced, and which of its events were written since. */
export interface EpilogueTracking {
  readonly state: EpilogueState;
  readonly written: ReadonlySet<KaijuEventType>;
}

export interface RenderedPage {
  /** The SSE frames to send ("" when nothing new). */
  readonly text: string;
  /** The last seq in `text` (unchanged when nothing new). */
  readonly lastSent: number;
  /** A terminal event without an epilogue was rendered: the stream ends after `text`. */
  readonly terminal: boolean;
  /** Epilogues announced in this page, each to be waited for from now. */
  readonly announced: readonly EpilogueState[];
  /** The epilogue tracked after this page (a new object when anything changed). */
  readonly epilogue: EpilogueTracking | undefined;
  /** The run's log goes on past `lastSent`: read again. */
  readonly dirty: boolean;
}

/**
 * One page of events as SSE text (KOBE-730, pure): events at or before `lastSent` are skipped;
 * a terminal event ends the page unless its `run.completed` announces an epilogue, which is then
 * tracked (events after it count as written for it).
 */
export function renderPage(
  page: { readonly events: Page["events"]; readonly run: RunState },
  lastSent: number,
  epilogue: EpilogueTracking | undefined,
): RenderedPage {
  let text = "";
  let sent = lastSent;
  let terminal = false;
  let tracking = epilogue;
  const announced: EpilogueState[] = [];
  for (const event of page.events) {
    if (event.seq <= sent) continue;
    text += formatSseEvent(event);
    sent = event.seq;
    if (tracking) {
      tracking = { state: tracking.state, written: new Set([...tracking.written, event.type]) };
    }
    if (isKaijuEventType(event.type) && isTerminalEventType(event.type)) {
      const state = announcedEpilogue(event);
      if (state) {
        announced.push(state);
        tracking = { state, written: new Set(state.written) };
        continue;
      }
      terminal = true;
      break;
    }
  }
  return {
    text,
    lastSent: sent,
    terminal,
    announced,
    epilogue: tracking,
    dirty: page.run.lastSeq > sent,
  };
}

export interface RunEventStreamInput {
  readonly runId: string;
  /** Resume cursor: the last seq the client has. */
  readonly cursor: number;
  readonly source: StreamSource;
  readonly hub: RunEventHub;
  readonly timings?: Partial<StreamTimings>;
  /** Called exactly once when the stream ends for any reason (frees the user's slot). */
  readonly onEnd?: (reason: StreamEndReason) => void;
  /**
   * Tears down the underlying connection (Node: destroy the socket). Needed for stalled clients:
   * the HTTP layer waits for the socket to drain before it reads the stream again, so ending the
   * stream alone would never reach a client that stopped reading. Without it the stream errors.
   */
  readonly abortConnection?: (() => void) | undefined;
  /**
   * The run ended before the cursor and its epilogue is still open (a reconnect after
   * `run.completed`, KOBE-234): the stream waits for the announced events as it would have.
   */
  readonly epilogue?: EpilogueState;
}

export type StreamEndReason =
  | "terminal" // terminal event sent, or run ended and fully delivered
  | "gone" // run deleted or compacted while streaming
  | "revoked" // session, membership or visibility lost
  | "client_closed"
  | "slow_consumer"
  | "shutdown"
  | "error";

const encoder = new TextEncoder();

/**
 * The SSE body for one run (spec §6.2): replay from Postgres after the cursor, then live, as one
 * sequence. Pull-based: Postgres is read only when the client has taken the previous chunk, so a
 * slow client never makes the server buffer more than one page (≤ PAGE_MAX_ROWS / PAGE_MAX_BYTES)
 * plus socket buffers; Postgres is the buffer. Hub hints while the client is behind only set a flag.
 *
 * Gapless and duplicate-free: every read asks for `seq > lastSent`, and seq is gapless with commit
 * order = seq order (KOBE-29), so whatever was read is a contiguous run of events after lastSent.
 * The subscription is registered before the first read, so no commit can fall between them.
 */
export function createRunEventStream(input: RunEventStreamInput): ReadableStream<Uint8Array> {
  const t = { ...STREAM_DEFAULTS, ...input.timings };
  const log = rootLogger.child({ component: "run-event-stream", runId: input.runId });
  let lastSent = input.cursor;
  let dirty = true;
  let keepaliveDue = false;
  let revalidateDue = false;
  let endReason: StreamEndReason | undefined;
  let ended = false;
  let pulling = false;
  let lastChunkAt = Date.now();
  let lastRevalidateAt = Date.now();
  let lastReadAt = Date.now();
  let wake: (() => void) | undefined;
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let unsubscribe: (() => void) | undefined;
  let ticker: NodeJS.Timeout | undefined;
  let quietTicker: NodeJS.Timeout | undefined;
  // KOBE-234: after a `run.completed` that announces an epilogue, the stream stays open for the
  // announced events until each arrived or the window closed (then it ends, as after a terminal).
  let epilogue: EpilogueTracking | undefined;
  let epilogueTimer: NodeJS.Timeout | undefined;

  const signal = () => {
    const w = wake;
    wake = undefined;
    w?.();
  };

  const armEpilogueTimer = (state: EpilogueState) => {
    const left = state.completedAtMs + SERVER_CALL_EPILOGUE_MAX_MS - Date.now();
    epilogueTimer = setTimeout(signal, Math.max(0, left) + 1);
    epilogueTimer.unref();
  };

  const waitForEpilogue = (state: EpilogueState) => {
    epilogue = { state, written: new Set(state.written) };
    armEpilogueTimer(state);
  };

  const epilogueStillOpen = () =>
    epilogue !== undefined &&
    epilogueOpen({
      epilogue: epilogue.state.purposes,
      written: epilogue.written,
      completedAtMs: epilogue.state.completedAtMs,
      nowMs: Date.now(),
    });

  const cleanup = (reason: StreamEndReason) => {
    if (ended) return;
    ended = true;
    unsubscribe?.();
    if (ticker) clearInterval(ticker);
    if (quietTicker) clearInterval(quietTicker);
    if (epilogueTimer) clearTimeout(epilogueTimer);
    signal();
    input.onEnd?.(reason);
  };

  /** Ends the stream now (not from inside pull). */
  const endNow = (reason: StreamEndReason, error?: Error) => {
    if (ended) return;
    cleanup(reason);
    try {
      if (error) controller?.error(error);
      else controller?.close();
    } catch {
      // already closed or errored
    }
  };

  const finish = (reason: StreamEndReason) => {
    endReason ??= reason;
    if (pulling) signal();
    else endNow(reason);
  };

  const subscriber: HubSubscriber = {
    hint(seq) {
      if (seq > lastSent) {
        dirty = true;
        signal();
      }
    },
    resync() {
      dirty = true;
      signal();
    },
    revalidate() {
      revalidateDue = true;
      signal();
    },
    close: () => finish("shutdown"),
  };

  const tick = () => {
    const now = Date.now();
    if (!pulling && now - lastChunkAt >= t.stallTimeoutMs) {
      log.info({ lastSent }, "dropping stalled SSE client; it resumes from its cursor");
      if (input.abortConnection) {
        cleanup("slow_consumer");
        input.abortConnection();
      } else {
        endNow("slow_consumer", new Error("slow consumer: client stopped reading"));
      }
      return;
    }
    keepaliveDue = true;
    if (now - lastReadAt >= t.safetyReadMs) dirty = true;
    if (now - lastRevalidateAt >= t.revalidateMs) revalidateDue = true;
    signal();
  };

  const enqueue = (ctrl: ReadableStreamDefaultController<Uint8Array>, text: string) => {
    ctrl.enqueue(encoder.encode(text));
    lastChunkAt = Date.now();
    keepaliveDue = false;
  };

  /** One pull: enqueue at most one chunk (a page of events or a keep-alive), or end. */
  const step = async (ctrl: ReadableStreamDefaultController<Uint8Array>): Promise<void> => {
    for (;;) {
      if (ended) return;
      if (endReason) {
        cleanup(endReason);
        ctrl.close();
        return;
      }
      if (revalidateDue) {
        revalidateDue = false;
        lastRevalidateAt = Date.now();
        if (!(await input.source.revalidate())) {
          endReason ??= "revoked";
          continue;
        }
      }
      if (dirty) {
        dirty = false;
        lastReadAt = Date.now();
        const page = await input.source.read(lastSent);
        if (ended) return;
        // An access hint arrived during the read: recheck before sending anything it returned.
        if (revalidateDue) {
          dirty = true;
          continue;
        }
        if (!page.run || page.run.compacted) {
          endReason ??= "gone";
          continue;
        }
        if (page.events.length > 0) {
          const rendered = renderPage({ events: page.events, run: page.run }, lastSent, epilogue);
          lastSent = rendered.lastSent;
          epilogue = rendered.epilogue;
          for (const state of rendered.announced) armEpilogueTimer(state);
          if (rendered.terminal) endReason ??= "terminal";
          if (epilogue && !epilogueStillOpen()) endReason ??= "terminal";
          if (rendered.dirty) dirty = true;
          if (rendered.text) {
            enqueue(ctrl, rendered.text);
            return;
          }
        }
        if (page.run.ended && page.run.lastSeq <= lastSent && !epilogueStillOpen()) {
          endReason ??= "terminal";
          continue;
        }
      }
      if (epilogue && !epilogueStillOpen()) {
        endReason ??= "terminal";
        continue;
      }
      if (keepaliveDue) {
        enqueue(ctrl, SSE_KEEPALIVE_FRAME);
        return;
      }
      if (dirty || revalidateDue || endReason) continue;
      await new Promise<void>((resolve) => (wake = resolve));
    }
  };

  return new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl;
      unsubscribe = input.hub.subscribe(input.runId, subscriber);
      // Check the viewer once now that access hints reach this stream (KOBE-221): a revoke that
      // committed between the route's check and this subscribe sent its hint to nobody.
      revalidateDue = true;
      if (input.epilogue) waitForEpilogue(input.epilogue);
      ctrl.enqueue(encoder.encode(formatSseRetry(t.retryMs)));
      lastChunkAt = Date.now();
      ticker = setInterval(tick, t.keepaliveMs);
      ticker.unref();
      quietTicker = setInterval(
        () => {
          if (Date.now() - lastReadAt < t.quietReadMs) return;
          dirty = true;
          signal();
        },
        Math.max(1, Math.floor(t.quietReadMs / 2)),
      );
      quietTicker.unref();
    },
    async pull(ctrl) {
      pulling = true;
      try {
        await step(ctrl);
      } catch (err) {
        // Transient database trouble: end cleanly; EventSource reconnects with Last-Event-ID.
        log.warn({ err, lastSent }, "SSE stream read failed; closing for client resume");
        if (!ended) {
          cleanup("error");
          ctrl.close();
        }
      } finally {
        pulling = false;
      }
    },
    cancel() {
      cleanup("client_closed");
    },
  });
}
