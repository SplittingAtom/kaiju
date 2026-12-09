import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SANDBOX_MAX_FRAME_BYTES, SANDBOX_SEND_PACE } from "@kaiju/protocol/sandbox-wire";
import { SendPacer, type PaceLimits } from "./pacer.js";

const LIMITS: PaceLimits = { framesPerSec: 100, frameBurst: 10, bytesPerSec: 1000, byteBurst: 100 };

describe("SendPacer", () => {
  beforeEach(() => vi.useFakeTimers({ now: 0 }));
  afterEach(() => vi.useRealTimers());

  function pacer(limits = LIMITS) {
    const out: string[] = [];
    const p = new SendPacer(limits, (text) => out.push(text));
    return { p, out };
  }

  it("sends a burst at once, then holds the rest in order until tokens refill", () => {
    const { p, out } = pacer();
    for (let i = 0; i < 25; i++) p.send(`${i}`);
    expect(out).toHaveLength(10);
    expect(p.queued).toBe(15);
    vi.advanceTimersByTime(50); // 100/s: 5 more frames
    expect(out).toHaveLength(15);
    vi.advanceTimersByTime(100);
    expect(out).toEqual(Array.from({ length: 25 }, (_, i) => `${i}`));
    expect(p.queued).toBe(0);
  });

  it("paces by bytes too, and lets a frame larger than the burst through once the bucket is full", () => {
    const { p, out } = pacer();
    p.send("x".repeat(60));
    p.send("y".repeat(60)); // 40 bytes left: waits 20 ms for 20 more
    expect(out).toHaveLength(1);
    vi.advanceTimersByTime(19);
    expect(out).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(out).toHaveLength(2);
    p.send("z".repeat(150)); // over the burst: waits for a full bucket, never stalls forever
    vi.advanceTimersByTime(100);
    expect(out).toHaveLength(3);
  });

  it("never exceeds the limits over any window (token bucket check)", () => {
    const sentAt: { t: number; bytes: number }[] = [];
    const p = new SendPacer(LIMITS, (text) => sentAt.push({ t: Date.now(), bytes: text.length }));
    for (let i = 0; i < 200; i++) p.send("a".repeat(1 + (i % 9)));
    vi.advanceTimersByTime(10_000);
    expect(sentAt).toHaveLength(200);
    let frames = LIMITS.frameBurst;
    let bytes = LIMITS.byteBurst;
    let at = 0;
    for (const s of sentAt) {
      frames = Math.min(LIMITS.frameBurst, frames + ((s.t - at) / 1000) * LIMITS.framesPerSec);
      bytes = Math.min(LIMITS.byteBurst, bytes + ((s.t - at) / 1000) * LIMITS.bytesPerSec);
      at = s.t;
      expect(frames).toBeGreaterThanOrEqual(1);
      expect(bytes).toBeGreaterThanOrEqual(s.bytes);
      frames -= 1;
      bytes -= s.bytes;
    }
  });

  it("is a no-op under budget: frames go out in the same tick, with no timer", () => {
    const { p, out } = pacer(SANDBOX_SEND_PACE);
    for (let i = 0; i < 200; i++) {
      p.send(`f${i}`);
      expect(out).toHaveLength(i + 1); // written synchronously, before send() returns
    }
    expect(p.queued).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sends one largest frame at once on a fresh connection, and a second within a bounded wait", () => {
    const { p, out } = pacer(SANDBOX_SEND_PACE);
    const big = "x".repeat(SANDBOX_MAX_FRAME_BYTES);
    p.send(big);
    expect(out).toHaveLength(1);
    p.send(big); // never deadlocks: waits for a full byte bucket (burst / rate), then goes
    const waitMs = Math.ceil((SANDBOX_MAX_FRAME_BYTES / SANDBOX_SEND_PACE.bytesPerSec) * 1000);
    vi.advanceTimersByTime(waitMs);
    expect(out).toHaveLength(2);
  });

  it("reset drops the queue and refills the buckets (a new connection)", () => {
    const { p, out } = pacer();
    for (let i = 0; i < 20; i++) p.send(`${i}`);
    p.reset();
    expect(p.queued).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(out).toHaveLength(10);
    for (let i = 0; i < 10; i++) p.send(`n${i}`);
    expect(out).toHaveLength(20);
  });

  it("drops the queued frames of one tag (an ended run) and keeps the rest in order (KOBE-483)", () => {
    const { p, out } = pacer();
    for (let i = 0; i < 10; i++) p.send(`b${i}`); // the burst
    p.send("a1", "run-a");
    p.send("x1");
    p.send("a2", "run-a");
    p.send("b-run", "run-b");
    expect(p.dropTagged("run-a")).toBe(2);
    expect(p.queued).toBe(2);
    vi.advanceTimersByTime(100);
    expect(out.slice(10)).toEqual(["x1", "b-run"]);
    expect(p.dropTagged("run-a")).toBe(0);
  });

  describe("control lane (KOBE-953)", () => {
    it("sends a control frame ahead of a bulk backlog, at the next token", () => {
      const { p, out } = pacer();
      for (let i = 0; i < 200; i++) p.send(`b${i}`); // 2 s of bulk at 100 frames/s
      expect(out).toHaveLength(10);
      p.send("policy", undefined, "control");
      vi.advanceTimersByTime(10); // one frame token
      expect(out.slice(10)).toEqual(["policy"]);
      vi.advanceTimersByTime(5000);
      expect(out.filter((t) => t.startsWith("b"))).toEqual(
        Array.from({ length: 200 }, (_, i) => `b${i}`),
      );
    });

    it("is never starved by a slow consumer: control waits at most one refill, however long the backlog", () => {
      const { p, out } = pacer();
      for (let i = 0; i < 100_000; i++) p.send(`b${i}`); // ~1000 s of bulk
      const waits: number[] = [];
      for (let k = 0; k < 20; k++) {
        vi.advanceTimersByTime(137);
        const at = Date.now();
        p.send(`c${k}`, undefined, "control");
        while (!out.includes(`c${k}`)) vi.advanceTimersByTime(1);
        waits.push(Date.now() - at);
      }
      expect(Math.max(...waits)).toBeLessThanOrEqual(10); // 1 / framesPerSec
      expect(out.filter((t) => t.startsWith("c"))).toEqual(
        Array.from({ length: 20 }, (_, k) => `c${k}`),
      );
    });

    it("keeps each lane in order, and control frames share the same buckets", () => {
      const sentAt: { t: number; text: string }[] = [];
      const p = new SendPacer(LIMITS, (text) => sentAt.push({ t: Date.now(), text }));
      for (let i = 0; i < 50; i++) {
        p.send(`b${i}`);
        if (i % 7 === 0) p.send(`c${i}`, undefined, "control");
      }
      vi.advanceTimersByTime(10_000);
      const texts = sentAt.map((s) => s.text);
      expect(texts.filter((t) => t.startsWith("b"))).toEqual(
        Array.from({ length: 50 }, (_, i) => `b${i}`),
      );
      expect(texts.filter((t) => t.startsWith("c"))).toEqual(
        Array.from({ length: 8 }, (_, k) => `c${k * 7}`),
      );
      // 58 frames at 100/s after a burst of 10: never faster than the frame bucket allows.
      expect(sentAt.at(-1)?.t).toBeGreaterThanOrEqual(480);
    });

    it("waits for the byte bucket like any frame, without waiting behind bulk", () => {
      const { p, out } = pacer();
      p.send("x".repeat(100)); // empties the byte bucket
      for (let i = 0; i < 5; i++) p.send("y".repeat(50));
      p.send("c".repeat(20), undefined, "control");
      vi.advanceTimersByTime(19);
      expect(out).toHaveLength(1);
      vi.advanceTimersByTime(1); // 20 bytes refilled: the control frame, not the 50-byte bulk one
      expect(out[1]).toBe("c".repeat(20));
    });

    it("dropTagged and reset clear both lanes", () => {
      const { p, out } = pacer();
      for (let i = 0; i < 10; i++) p.send(`b${i}`);
      p.send("a-bulk", "run-a");
      p.send("a-control", "run-a", "control");
      p.send("keep", undefined, "control");
      expect(p.queued).toBe(3);
      expect(p.dropTagged("run-a")).toBe(2);
      vi.advanceTimersByTime(100);
      expect(out.slice(10)).toEqual(["keep"]);
      for (let i = 0; i < 20; i++) p.send(`n${i}`, undefined, i % 2 ? "control" : "bulk");
      p.reset();
      expect(p.queued).toBe(0);
    });
  });
});
