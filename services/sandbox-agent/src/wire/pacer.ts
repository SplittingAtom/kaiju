/**
 * Outbound send pacing (KOBE-429). The server charges every inbound frame against a per-connection
 * frame and byte token bucket and closes the connection on the first frame over it (connection.ts
 * `#rateOk`). A reconnect replays the whole un-acked backlog at once, which could exceed that and
 * get the connection closed again and again. The agent therefore runs the same kind of bucket,
 * set below the server's (`SANDBOX_SEND_PACE`), and holds frames until it has the tokens: nothing
 * is dropped while the connection lives except the tagged frames of a run that ended meanwhile
 * (`dropTagged`, KOBE-483).
 *
 * Two lanes share the buckets (KOBE-953). `bulk` carries the streamed and journaled frames
 * (`pi.event`, `trace.spans`, and everything whose order against them matters); `control` carries
 * the frames something waits on with a timeout (a policy check, a tool's request, heartbeats).
 * Each lane is FIFO, and the next control frame always goes before the next bulk frame, so a
 * backlog of streamed deltas (a fast model writing a 512 KiB tool call queues ~80 s of them) never
 * holds a control frame longer than one refill of the buckets.
 */
export interface PaceLimits {
  readonly framesPerSec: number;
  readonly frameBurst: number;
  readonly bytesPerSec: number;
  readonly byteBurst: number;
}

export type PaceLane = "control" | "bulk";

interface Entry {
  readonly text: string;
  readonly bytes: number;
  readonly tag: string | undefined;
}

/** One FIFO lane; `head` skips sent entries without shifting the array on every frame. */
class Lane {
  entries: Entry[] = [];
  head = 0;

  get size(): number {
    return this.entries.length - this.head;
  }

  peek(): Entry | undefined {
    return this.entries[this.head];
  }

  dropTagged(tag: string): number {
    const waiting = this.entries.slice(this.head);
    const kept = waiting.filter((entry) => entry.tag !== tag);
    if (kept.length === waiting.length) return 0;
    this.entries = kept;
    this.head = 0;
    return waiting.length - kept.length;
  }

  clear(): void {
    this.entries.length = 0;
    this.head = 0;
  }

  /** Drop sent entries from the front now and then, so a long backlog does not stay in memory. */
  compact(): void {
    if (this.head >= this.entries.length) {
      this.clear();
      return;
    }
    if (this.head < 1024 || this.head * 2 < this.entries.length) return;
    this.entries.splice(0, this.head);
    this.head = 0;
  }
}

export class SendPacer {
  readonly #limits: PaceLimits;
  readonly #write: (text: string) => void;
  readonly #control = new Lane();
  readonly #bulk = new Lane();
  #frames: number;
  #bytes: number;
  #at = Date.now();
  #timer: NodeJS.Timeout | undefined;
  #draining = false;

  constructor(limits: PaceLimits, write: (text: string) => void) {
    this.#limits = limits;
    this.#write = write;
    this.#frames = limits.frameBurst;
    this.#bytes = limits.byteBurst;
  }

  /** Frames waiting for tokens, both lanes. */
  get queued(): number {
    return this.#control.size + this.#bulk.size;
  }

  /**
   * Queue a frame; `tag` (a run id) lets `dropTagged` withdraw it while it still waits. A control
   * frame re-plans a wait computed for a bulk frame, so it goes at its own next token.
   */
  send(text: string, tag?: string, lane: PaceLane = "bulk"): void {
    const entry = { text, bytes: Buffer.byteLength(text), tag };
    (lane === "control" ? this.#control : this.#bulk).entries.push(entry);
    if (this.#draining) return;
    if (this.#timer !== undefined) {
      if (lane !== "control") return;
      clearTimeout(this.#timer);
    }
    this.#drain();
  }

  /** Withdraw every waiting frame tagged `tag`; returns how many were dropped. */
  dropTagged(tag: string): number {
    return this.#control.dropTagged(tag) + this.#bulk.dropTagged(tag);
  }

  /** A new connection: forget what was queued for the old one and start with full buckets. */
  reset(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#control.clear();
    this.#bulk.clear();
    this.#frames = this.#limits.frameBurst;
    this.#bytes = this.#limits.byteBurst;
    this.#at = Date.now();
  }

  #refill(): void {
    const now = Date.now();
    const elapsed = (now - this.#at) / 1000;
    this.#at = now;
    const { framesPerSec, frameBurst, bytesPerSec, byteBurst } = this.#limits;
    this.#frames = Math.min(frameBurst, this.#frames + elapsed * framesPerSec);
    this.#bytes = Math.min(byteBurst, this.#bytes + elapsed * bytesPerSec);
  }

  #drain(): void {
    this.#timer = undefined;
    this.#draining = true;
    try {
      this.#drainQueued();
    } finally {
      this.#draining = false;
    }
  }

  #drainQueued(): void {
    this.#refill();
    for (;;) {
      const lane = this.#control.size > 0 ? this.#control : this.#bulk;
      const next = lane.peek();
      if (next === undefined) break;
      // A frame bigger than the byte burst goes out once the bucket is full (never stalls).
      const needBytes = Math.min(next.bytes, this.#limits.byteBurst);
      if (this.#frames < 1 || this.#bytes < needBytes) {
        this.#schedule(needBytes);
        this.#control.compact();
        this.#bulk.compact();
        return;
      }
      this.#frames -= 1;
      this.#bytes -= next.bytes;
      lane.head += 1;
      this.#write(next.text);
    }
    this.#control.clear();
    this.#bulk.clear();
  }

  #schedule(needBytes: number): void {
    const { framesPerSec, bytesPerSec } = this.#limits;
    const frameWait = Math.max(0, 1 - this.#frames) / framesPerSec;
    const byteWait = Math.max(0, needBytes - this.#bytes) / bytesPerSec;
    const ms = Math.max(1, Math.ceil(Math.max(frameWait, byteWait) * 1000));
    this.#timer = setTimeout(() => this.#drain(), ms);
  }
}
