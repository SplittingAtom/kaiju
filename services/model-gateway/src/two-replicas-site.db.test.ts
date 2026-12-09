import { randomUUID } from "node:crypto";
import {
  createDb,
  recordModelUsage,
  sql,
  teams,
  users,
  type BudgetLine,
  type KaijuDatabase,
} from "@kaiju/db";
import { createTestDatabase, testServerUrl, type TestDatabase } from "@kaiju/db/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { BudgetGate } from "./budget-gate.js";
import { DbReservations } from "./reservations-db.js";
import type { ReserveRequest, ReserveVerdict } from "./reservations.js";
import type { CallContext, GateDecision } from "./seams.js";

/**
 * KOBE-121 (ac-1) at the gate level: two gate instances ("replicas", each with its own pool and
 * spend cache) share one Postgres and one site-wide token budget across several teams. Ledger
 * rows are really written (the run_usage trigger keeps the counters) but never pushed to the
 * gates (no spend hints): each gate's cached spend goes stale for its TTL. Also: a crashed
 * replica's holds expire and free the budget, and leave no live row behind.
 *
 * KOBE-278 / KOBE-261: no wall-clock races. Every fire-and-forget release and settle is tracked
 * and awaited, and the load test runs until the budget is used up rather than for a fixed time. A
 * check made on a spend read that predates the calls that used the budget up is reproduced step
 * by step.
 *
 * KOBE-286: the reservation reads the spend itself, so settled holds end at once, as in
 * production (no `settleHoldMs`), and a nearly used-up budget is not refused early.
 *
 * KOBE-952: the file has a database of its own. The site counters and holds it measures are shared
 * by every team in a database, and the suite's other files, run at the same time when
 * VITEST_MAX_WORKERS overrides `fileParallelism: false`, wrote spend into them mid-test (a budget
 * used up before 20 calls, or 59 tokens too many). Nothing depends on the wall clock either: the
 * gates' spend caches run on a test clock that only the test moves, and a crashed replica's holds
 * expire because the test moves their database-clock expiry back by one TTL, after checking that
 * each expiry was set one TTL after its hold was taken. A failed test's leftover holds are cleared
 * after it, so one failure cannot fail the next tests.
 */
const CALL = 100;
const ALLOWED = 20;
/** The budget on top of what the site spent before each test (the counters are site-wide). */
const LIMIT = ALLOWED * CALL + CALL / 2;
const CACHE_TTL_MS = 300;
/** How far the test clock moves per admit attempt in the load test (a cache lives 12 attempts). */
const STEP_MS = 25;
/** Safety cap for the load test's attempts: far above what it needs, only to fail instead of hanging. */
const MAX_ATTEMPTS = 20_000;
const salt = "two-replica-test-salt";
const teamIds = [randomUUID(), randomUUID(), randomUUID()];
const member = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
/** Members that write ledger rows (run_usage needs the user). */
const MEMBERS = [
  ...Array.from({ length: 40 }, (_, i) => i),
  ...Array.from({ length: 30 }, (_, i) => 200 + i),
  ...Array.from({ length: 6 }, (_, i) => 300 + i),
];

/** The gates' clock (spend caches): moves only when a test moves it. */
const clock = { t: 0 };
const now = () => clock.t;

let database: TestDatabase;
let owner: KaijuDatabase;
let writer: KaijuDatabase;
const dbs: KaijuDatabase[] = [];

/** The site's token spend this month, from the counters (database clock). */
const siteSpent = async () => {
  const r = await owner.db.execute<{ t: string }>(
    sql`SELECT COALESCE(sum(tokens), 0) AS t FROM site_model_spend_daily
         WHERE day >= date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date`,
  );
  return Number(r.rows[0]?.t ?? 0);
};
/** What the site had spent before the running test. */
const base = { spent: 0 };
const spentSinceStart = async () => (await siteSpent()) - base.spent;
const siteLine = (spent: number): BudgetLine => ({
  scope: "site",
  userId: undefined,
  period: "month",
  periodStart: "2026-10-01",
  unit: "tokens",
  limit: base.spent + LIMIT,
  spent,
});
const call = (teamId: string, userId: string): CallContext => ({
  teamId,
  userId,
  sandboxId: randomUUID(),
  runId: undefined,
  route: "openai",
  path: "/v1/chat/completions",
  model: undefined,
  inputEstimate: CALL - 20,
  outputAllowance: 20,
  callId: randomUUID(),
});

/**
 * Tracks every end() and extend() (the gate's release and settle are fire-and-forget) so a test can wait for
 * them; `park()` holds each reserve before it reaches the database until `unpark()`.
 */
class TrackedReservations extends DbReservations {
  private readonly pending = new Set<Promise<void>>();
  private parked: Promise<void> | undefined;
  private unparkAll: (() => void) | undefined;
  waiting = 0;
  private track(p: Promise<void>): Promise<void> {
    this.pending.add(p);
    return p.finally(() => this.pending.delete(p));
  }
  override end(teamId: string, callIds: readonly string[], keepMs?: number): Promise<void> {
    return this.track(super.end(teamId, callIds, keepMs));
  }
  override extend(teamId: string, callIds: readonly string[]): Promise<void> {
    return this.track(super.extend(teamId, callIds));
  }
  override async reserve(r: ReserveRequest): Promise<ReserveVerdict> {
    if (this.parked) {
      this.waiting++;
      await this.parked;
    }
    return super.reserve(r);
  }
  park(): void {
    this.parked = new Promise((resolve) => (this.unparkAll = resolve));
  }
  unpark(): void {
    this.parked = undefined;
    this.unparkAll?.();
  }
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }
}

/** A replica as production wires it: the spend from the counters, cached; no settle hold. */
const replica = (reservationTtlMs: number) => {
  const app = createDb(database.appUrl, { max: 4 });
  dbs.push(app);
  const reservations = new TrackedReservations(app.db, { ttlMs: reservationTtlMs, salt });
  const gate = new BudgetGate(
    {
      load: async () => ({ lines: [siteLine(await siteSpent())], requestsPerMinute: 10_000 }),
      prices: async () => new Map(),
    },
    { ttlMs: CACHE_TTL_MS, reservations, now },
  );
  return { gate, reservations };
};
/** Yields to the other workers (interleaving only: no result depends on how long it takes). */
const yieldTurn = () => new Promise((r) => setImmediate(r));
const liveHolds = async () => {
  const r = await owner.db.execute<{ n: string }>(
    sql`SELECT count(*) AS n FROM site_budget_reservations WHERE expires_at > clock_timestamp()`,
  );
  return Number(r.rows[0]?.n ?? 0);
};
/** The database clock, as text (full precision), to compare expiries with in SQL. */
const dbNow = async () => {
  const r = await owner.db.execute<{ t: string }>(sql`SELECT clock_timestamp()::text AS t`);
  return r.rows[0]?.t ?? "";
};
/** A fresh start: no live hold, and the budget counted from the site's spend now. */
const fresh = async () => {
  expect(await liveHolds()).toBe(0);
  base.spent = await siteSpent();
};
/** Admits `n` calls one after another; the budget leaves room for all of them. */
const admitAll = async (n: number, admit: (i: number) => Promise<GateDecision>) => {
  for (let i = 0; i < n; i++) expect(await admit(i), `admit ${i}`).toMatchObject({ ok: true });
};
/** Writes an admitted call's ledger row (one call's tokens), as the sink does. */
const write = (ctx: CallContext) =>
  recordModelUsage(writer.db, [
    {
      id: randomUUID(),
      teamId: ctx.teamId,
      userId: ctx.userId,
      sandboxId: ctx.sandboxId,
      runId: undefined,
      at: new Date(),
      route: "openai",
      model: "kobe-unpriced/m",
      status: 200,
      inputTokens: CALL - 20,
      outputTokens: 20,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      usageSource: "reported",
      durationMs: 1,
      ttfbMs: 1,
      aborted: false,
    },
  ]);
/** The call ended with its row on its way (release), the row landed, then it is settled. */
const finish = async (gate: BudgetGate, ctx: CallContext, d: GateDecision) => {
  if (d.ok) d.release?.(true);
  await write(ctx);
  gate.settle(ctx.teamId, [ctx.callId ?? ""]);
};

beforeAll(async () => {
  // Its own database: no other test file can write site-wide spend or holds into it.
  database = await createTestDatabase(testServerUrl());
  owner = createDb(database.ownerUrl);
  await owner.db
    .insert(teams)
    .values(teamIds.map((id) => ({ id, slug: `ir-${id.slice(0, 8)}`, name: "I" })));
  writer = createDb(database.appUrl, { max: 8 });
  await writer.db
    .insert(users)
    .values(MEMBERS.map((i) => ({ id: member(i), name: "M", email: `${member(i)}@ir.test` })));
});
afterEach(async () => {
  // A failed test may leave holds behind: they must not decide the next test.
  await owner.db.execute(sql`DELETE FROM site_budget_reservations`);
});
afterAll(async () => {
  await Promise.all([...dbs, writer, owner].map((d) => d.close()));
  await database.drop();
});

describe("two gate replicas, one site-wide hard budget (KOBE-121 ac-1)", () => {
  it("calls over time on both replicas, with stale caches, overshoot by at most one call", async () => {
    await fresh();
    const replicas = [replica(60_000), replica(60_000)];
    let admitted = 0;
    let written = 0;
    // Runs until the budget is used up, then for two more cache lifetimes: every cache goes stale
    // while calls keep coming. The test clock moves one step per admit attempt, so how slow the
    // machine is changes nothing.
    let usedUpAt: number | undefined;
    let attempts = 0;
    const running = () => {
      if (attempts >= MAX_ATTEMPTS) return false;
      if (usedUpAt === undefined && written * CALL >= LIMIT) usedUpAt = clock.t;
      return usedUpAt === undefined || clock.t - usedUpAt < 2 * CACHE_TTL_MS;
    };
    // 40 members over 3 teams, half on each replica, each making calls back to back.
    const worker = async (i: number) => {
      const gate = replicas[i % 2]?.gate;
      if (!gate) throw new Error("no replica");
      while (running()) {
        const ctx = call(teamIds[i % 3] ?? "", member(i));
        attempts++;
        clock.t += STEP_MS;
        const d = await gate.admit(ctx);
        if (!d.ok) {
          await yieldTurn();
          continue;
        }
        admitted++;
        await yieldTurn();
        await finish(gate, ctx, d);
        written++;
      }
    };
    await Promise.all(Array.from({ length: 40 }, (_, i) => worker(i)));
    await Promise.all(replicas.map((r) => r.reservations.idle()));
    const spent = await spentSinceStart();
    const overshoot = Math.max(0, spent - LIMIT);
    console.info(
      `KOBE-121 site line: limit ${LIMIT}, one call ${CALL}, admitted ${admitted}, spent ${spent}, overshoot ${overshoot}`,
    );
    expect(usedUpAt).toBeDefined();
    expect(spent).toBe(admitted * CALL);
    expect(overshoot).toBeLessThanOrEqual(CALL);
    expect(admitted).toBeGreaterThanOrEqual(ALLOWED);
    expect(await liveHolds()).toBe(0);
  });

  it("a check made on a spend read older than the calls that used the budget up is refused (KOBE-278)", async () => {
    await fresh();
    const a = replica(60_000);
    const b = replica(60_000);
    // B reads the spend (nothing yet) for four members, then each check waits in a queue.
    b.reservations.park();
    const late = Array.from({ length: 4 }, (_, i) => {
      const ctx = call(teamIds[i % 3] ?? "", member(100 + i));
      return b.gate.admit(ctx);
    });
    while (b.reservations.waiting < late.length) await yieldTurn();
    // Meanwhile A uses up the budget; the rows land and settle slowly, after the cache TTL.
    const done: [CallContext, GateDecision][] = [];
    await admitAll(ALLOWED + 1, async (i) => {
      const ctx = call(teamIds[i % 3] ?? "", member(200 + i));
      const d = await a.gate.admit(ctx);
      if (d.ok) done.push([ctx, d]);
      return d;
    });
    clock.t += CACHE_TTL_MS;
    for (const [ctx, d] of done) await finish(a.gate, ctx, d);
    await a.reservations.idle();
    // A's holds are gone; B's spend read predates every one of those rows.
    expect(await liveHolds()).toBe(0);
    b.reservations.unpark();
    const decisions = await Promise.all(late);
    // Free any late admit before asserting, so a failure here leaves no hold to later tests.
    for (const d of decisions) if (d.ok) d.release?.(false);
    await b.reservations.idle();
    const admittedLate = decisions.filter((d) => d.ok).length;
    const overshoot = Math.max(0, (await spentSinceStart()) + admittedLate * CALL - LIMIT);
    console.info(`KOBE-278 slow check: admitted late ${admittedLate}, overshoot ${overshoot}`);
    expect(overshoot).toBeLessThanOrEqual(CALL);
    for (const d of decisions) expect(d).toMatchObject({ ok: false, code: "budget_exhausted" });
    expect(await liveHolds()).toBe(0);
  });

  it("a crashed replica's holds free the budget by themselves and leave no live row", async () => {
    await fresh();
    // Long enough that no hold can expire while the test runs, however slow the machine is.
    const CRASH_TTL_MS = 600_000;
    const healthy = replica(60_000);
    const crashing = replica(CRASH_TTL_MS);
    // The crashing replica takes the whole budget (20 calls and a half) and then dies.
    const before = await dbNow();
    await admitAll(ALLOWED + 1, (i) =>
      crashing.gate.admit(call(teamIds[i % 3] ?? "", randomUUID())),
    );
    const after = await dbNow();
    // Each hold expires one TTL after it was taken, on the database clock.
    const ttl = sql`make_interval(secs => ${CRASH_TTL_MS / 1000})`;
    const timed = await owner.db.execute<{ n: string; ok: string }>(
      sql`SELECT count(*) AS n,
                 count(*) FILTER (WHERE expires_at BETWEEN ${before}::timestamptz + ${ttl}
                                                       AND ${after}::timestamptz + ${ttl}) AS ok
            FROM site_budget_reservations`,
    );
    expect(timed.rows[0]).toEqual({ n: String(ALLOWED + 1), ok: String(ALLOWED + 1) });
    // Full of the crashed replica's holds, not of spend: wait and retry (KOBE-443 review H1).
    expect(await healthy.gate.admit(call(teamIds[0] ?? "", randomUUID()))).toMatchObject({
      ok: false,
      status: 429,
      code: "too_many_calls_in_flight",
    });
    // One TTL passes on the database clock for those holds (each expiry moves back by the TTL,
    // so it lies before `after`, which is in the past): nobody ends them, they expire.
    await owner.db.execute(
      sql`UPDATE site_budget_reservations SET expires_at = expires_at - ${ttl}`,
    );
    expect(await liveHolds()).toBe(0);
    // Then the budget is free again.
    const again = await healthy.gate.admit(call(teamIds[0] ?? "", randomUUID()));
    expect(again.ok).toBe(true);
    if (again.ok) again.release?.(false);
    await healthy.reservations.idle();
    expect(await liveHolds()).toBe(0);
  });

  it("a nearly used-up budget still admits a call: written calls count once (KOBE-286)", async () => {
    await fresh();
    const replicas = [replica(60_000), replica(60_000)] as const;
    // Five members on both replicas spend 20 calls (2000 of 2050), each written and settled.
    for (let round = 0; round < 4; round++) {
      for (let m = 0; m < 5; m++) {
        const r = replicas[m % 2] ?? replicas[0];
        const ctx = call(teamIds[m % 3] ?? "", member(300 + m));
        const d = await r.gate.admit(ctx);
        expect(d, `round ${round}, member ${m}`).toMatchObject({ ok: true });
        await finish(r.gate, ctx, d);
        await r.reservations.idle();
      }
    }
    expect(await spentSinceStart()).toBe(20 * CALL);
    // Nothing runs: 2000 of 2050 is spent, so one more call is admitted (and may overshoot by
    // at most itself). Settled holds still counting next to the spend would refuse it (402),
    // which the server turns into a run stopped for good.
    const last = call(teamIds[0] ?? "", member(305));
    const d = await replicas[1].gate.admit(last);
    expect(d).toMatchObject({ ok: true });
    await finish(replicas[1].gate, last, d);
    await Promise.all(replicas.map((r) => r.reservations.idle()));
    // And then the budget is used up.
    expect(await replicas[0].gate.admit(call(teamIds[1] ?? "", member(304)))).toMatchObject({
      ok: false,
      code: "budget_exhausted",
    });
  });
});
