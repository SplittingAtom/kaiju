import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { KaijuEvent } from "@kaiju/protocol";
import { appendRunEvents, appendRunEventsInTx, deferRunHints, withAppendTx } from "./append.js";
import { createRunHintNotifier, pgHintSender } from "./hint-notifier.js";
import { decodeHint, RUN_EVENTS_CHANNEL } from "./notify.js";
import { EventStreamFixture, delta, range, type Person } from "../testing/event-stream-fixture.js";

// KOBE-979: appends through withAppendTx commit without a NOTIFY; the hint goes out after commit,
// coalesced per run, from the process's notifier. Replica 0 and 1 run the production wiring
// (createServerDeps installs the notifier); keep-alive far away so delivery proves the hint path.
const fx = new EventStreamFixture();
let alice: Person;
let fran: Person;
let finance = "";

beforeAll(async () => {
  await fx.setup([{ timings: { keepaliveMs: 10_000 } }, { timings: { keepaliveMs: 10_000 } }]);
  [alice, fran] = (await Promise.all(["alice", "fran"].map((n) => fx.person(n)))) as [
    Person,
    Person,
  ];
  finance = await fx.team("finance", fran, [alice]);
});

afterAll(() => fx.teardown());

async function listen(): Promise<{ heard: string[]; end: () => Promise<void> }> {
  const listener = new pg.Client({ connectionString: fx.database.appUrl });
  await listener.connect();
  const heard: string[] = [];
  listener.on("notification", (m) => heard.push(m.payload ?? ""));
  await listener.query(`LISTEN ${RUN_EVENTS_CHANNEL}`);
  return { heard, end: () => listener.end() };
}

const seqs = (events: readonly KaijuEvent[]) => events.map((e) => e.seq);

describe("deferred run event hints (KOBE-979)", () => {
  it("commits appends without a NOTIFY in the transaction and hands the newest seq to the sink after commit", async () => {
    const run = await fx.run(finance, alice);
    const other = await fx.run(finance, alice);
    const sunk: string[] = [];
    const restore = deferRunHints(fx.db, { hint: (r, s) => sunk.push(`${r}:${s}`) });
    const l = await listen();
    try {
      await appendRunEvents(fx.db, finance, run, [delta("a"), delta("b")]);
      // Two appends to one run and one to another in one transaction: one hint per run.
      await withAppendTx(fx.db, finance, async (tx) => {
        await appendRunEventsInTx(tx, finance, run, [delta("c")]);
        await appendRunEventsInTx(tx, finance, run, [delta("d"), delta("e")]);
        await appendRunEventsInTx(tx, finance, other, [delta("x")]);
      });
      // Rolled back: nothing reaches the sink.
      await withAppendTx(fx.db, finance, async (tx) => {
        await appendRunEventsInTx(tx, finance, run, [delta("rolled back")]);
        tx.rollback();
      }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 200));
      expect(l.heard).toEqual([]); // no NOTIFY rode on any append transaction
      expect(sunk).toEqual([`${run}:2`, `${run}:5`, `${other}:1`]);
      expect(await fx.seqsInDb(finance, run)).toEqual([1, 2, 3, 4, 5]);
    } finally {
      restore();
      await l.end();
    }
  });

  it("sends each hint only after its events are readable, coalesced, ending at the newest seq", async () => {
    const run = await fx.run(finance, alice);
    const notifier = createRunHintNotifier({
      send: pgHintSender(fx.db),
      log: { warn: () => undefined },
      minIntervalMs: 50,
    });
    const restore = deferRunHints(fx.db, notifier);
    const l = await listen();
    const checks: Promise<void>[] = [];
    l.heard.length = 0;
    try {
      const writers = range(1, 3).map(async (w) => {
        for (let i = 0; i < 20; i++) {
          await appendRunEvents(fx.db, finance, run, [delta(`w${w}-${i}`, `w${w}`)]);
        }
      });
      // Each hint, as heard: the events up to its seq are already committed.
      const seen = new Set<string>();
      const poll = setInterval(() => {
        for (const p of l.heard) {
          if (seen.has(p)) continue;
          seen.add(p);
          const hint = decodeHint(p);
          if (hint?.runId !== run) continue;
          checks.push(
            fx.seqsInDb(finance, run).then((inDb) => {
              expect(inDb.length).toBeGreaterThanOrEqual(hint.seq);
            }),
          );
        }
      }, 1);
      await Promise.all(writers);
      await expect.poll(() => l.heard.at(-1), { timeout: 5_000 }).toBe(`${run}:60`);
      clearInterval(poll);
      await Promise.all(checks);
      // 60 appends, far fewer NOTIFYs (one per 50 ms window at most).
      expect(l.heard.length).toBeLessThan(60);
      // Hints of one run arrive in commit order of their sends: never backwards.
      const heardSeqs = l.heard.map((p) => decodeHint(p)?.seq ?? 0);
      expect(heardSeqs).toEqual([...heardSeqs].sort((a, b) => a - b));
    } finally {
      restore();
      await notifier.close();
      await l.end();
    }
  });

  it("streams every event in order to watchers on both replicas through the deferred hints", async () => {
    const run = await fx.run(finance, alice);
    const onA = await fx.stream(0, alice, run);
    const onB = await fx.stream(1, alice, run);
    await onA.next(); // retry
    await onB.next();
    const writers = range(0, 1).map(async (r) => {
      for (let i = 0; i < 25; i++) {
        await appendRunEvents(fx.replica(r).deps.database.db, finance, run, [delta(`${r}-${i}`)]);
      }
    });
    await Promise.all(writers);
    await fx.complete(finance, run);
    const a = await onA.rest();
    const b = await onB.rest();
    expect(seqs(a)).toEqual(range(1, 51));
    expect(seqs(b)).toEqual(range(1, 51));
  });
});
