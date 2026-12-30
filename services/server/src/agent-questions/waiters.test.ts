import { describe, expect, it } from "vitest";
import { QuestionWaiters } from "./waiters.js";
import { decodeBusHint, encodeBusHint } from "../sandbox-wire/bus.js";

const ID = "11111111-1111-4111-8111-111111111111";

describe("QuestionWaiters (KOBE-1169)", () => {
  it("wakes the polls held on a question by its hint, and only those", async () => {
    const w = new QuestionWaiters();
    let woke = 0;
    const a = w.wait(ID, 60_000).then(() => (woke += 1));
    const b = w.wait(ID, 60_000).then(() => (woke += 1));
    void w.wait("other", 60_000);
    expect(w.size).toBe(3);
    w.onHint(ID);
    await Promise.all([a, b]);
    expect(woke).toBe(2);
    expect(w.size).toBe(1);
    w.onResync();
    await new Promise((r) => setImmediate(r));
    expect(w.size).toBe(0);
  });

  it("ends a wait on its timer or when its signal aborts", async () => {
    const w = new QuestionWaiters();
    await w.wait(ID, 5);
    const abort = new AbortController();
    const held = w.wait(ID, 60_000, abort.signal);
    abort.abort();
    await held;
    expect(w.size).toBe(0);
    await w.wait(ID, 60_000, abort.signal); // already aborted: at once
  });

  it("rides the bus as ask:<id>", () => {
    expect(decodeBusHint(encodeBusHint({ kind: "ask", id: ID }))).toEqual({ kind: "ask", id: ID });
  });
});
