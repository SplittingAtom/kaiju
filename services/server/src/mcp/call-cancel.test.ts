import { describe, expect, it } from "vitest";
import { createCallCancelRegistry, CALL_CANCEL_CHANNEL } from "./call-cancel.js";
import type { ListenSubscriber } from "../pg-listen.js";

/** KOBE-1023: two server replicas share a fake NOTIFY bus. */
function replicas(opts: { ttlMs?: number; maxEntries?: number } = {}) {
  const subscribers: ListenSubscriber[] = [];
  let t = 0;
  const make = () =>
    createCallCancelRegistry({
      listen: {
        subscribe: (channel, sub) => {
          expect(channel).toBe(CALL_CANCEL_CHANNEL);
          subscribers.push(sub);
          return () => undefined;
        },
      },
      send: (_c, payload) => {
        for (const s of subscribers) s.notification(payload);
        return Promise.resolve();
      },
      now: () => t,
      ...opts,
    });
  return { a: make(), b: make(), tick: (ms: number) => (t += ms) };
}

const call = { request_id: 4, thread_id: "th" };

describe("call cancel registry", () => {
  it("is heard on another replica, once, and only for that sandbox, connector and call", async () => {
    const { a, b } = replicas();
    await a.cancel("sb", "conn", call);
    expect(b.take("sb2", "conn", call)).toBe(false);
    expect(b.take("sb", "conn2", call)).toBe(false);
    expect(b.take("sb", "conn", { request_id: 5, thread_id: "th" })).toBe(false);
    expect(b.take("sb", "conn", call)).toBe(true);
    expect(b.take("sb", "conn", call)).toBe(false);
  });

  it("is idempotent: a repeated cancel is one entry", async () => {
    const { a, b } = replicas();
    await a.cancel("sb", "conn", call);
    await a.cancel("sb", "conn", call);
    expect(b.take("sb", "conn", call)).toBe(true);
    expect(b.take("sb", "conn", call)).toBe(false);
  });

  it("expires and stays bounded", async () => {
    const { a, b, tick } = replicas({ ttlMs: 1000, maxEntries: 2 });
    await a.cancel("sb", "c", { request_id: 1 });
    tick(1500);
    expect(b.take("sb", "c", { request_id: 1 })).toBe(false);
    await a.cancel("sb", "c", { request_id: 1 });
    await a.cancel("sb", "c", { request_id: 2 });
    await a.cancel("sb", "c", { request_id: 3 });
    expect(b.take("sb", "c", { request_id: 1 })).toBe(false);
    expect(b.take("sb", "c", { request_id: 3 })).toBe(true);
  });

  it("ignores malformed notifications and survives a failed send", async () => {
    let sub: ListenSubscriber | undefined;
    const r = createCallCancelRegistry({
      listen: { subscribe: (_c, s) => ((sub = s), () => undefined) },
      send: () => Promise.reject(new Error("down")),
      log: { warn: () => undefined },
    });
    sub?.notification("not json");
    sub?.notification('{"a":1}');
    await expect(r.cancel("sb", "c", { request_id: 1 })).resolves.toBeUndefined();
    expect(r.take("sb", "c", { request_id: 1 })).toBe(true);
  });
});
