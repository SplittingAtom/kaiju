import { randomUUID } from "node:crypto";
import { createDb, sql, teams, withTeam, type BudgetLine, type KaijuDatabase } from "@kaiju/db";
import { WORKSPACE_SPEND_USER_ID } from "@kaiju/protocol";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { waitFor } from "@kaiju/protocol/testing";
import { BudgetGate } from "./budget-gate.js";
import { DbReservations } from "./reservations-db.js";
import type { CallContext } from "./seams.js";

/**
 * KOBE-120 with real Postgres: reservations are shared through the database (a second gate on
 * the same database sees the first's), end on release and settle, and expire by themselves.
 * (The full two-replica race is KOBE-121.)
 */
let app: KaijuDatabase;
const team = randomUUID();
const line: BudgetLine = {
  scope: "user",
  userId: undefined,
  period: "month",
  periodStart: "2026-10-01",
  unit: "tokens",
  limit: 1000,
  spent: 0,
};
const call = (userId: string): CallContext => ({
  teamId: team,
  userId,
  sandboxId: randomUUID(),
  runId: undefined,
  route: "openai",
  path: "/v1/chat/completions",
  model: undefined,
  inputEstimate: 400,
  outputAllowance: 100,
  callId: randomUUID(),
});
/** Records every end() and extend() so a test can wait for the gate's fire-and-forget calls. */
class TrackedReservations extends DbReservations {
  readonly pending = new Set<Promise<void>>();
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
  async idle(): Promise<void> {
    await Promise.allSettled([...this.pending]);
  }
}
const gateOn = (ttlMs: number, settleHoldMs?: number) => {
  const reservations = new TrackedReservations(app.db, { ttlMs, salt: "test-salt" });
  const gate = new BudgetGate(
    {
      load: async () => ({ lines: [line], requestsPerMinute: 10_000 }),
      prices: async () => new Map(),
    },
    { ttlMs: 1_000, reservations, ...(settleHoldMs !== undefined ? { settleHoldMs } : {}) },
  );
  return { gate, idle: () => reservations.idle() };
};

beforeAll(async () => {
  const owner = createDb(inject("ownerUrl"));
  await owner.db.insert(teams).values({ id: team, slug: `r-${team.slice(0, 8)}`, name: "R" });
  await owner.close();
  app = createDb(inject("appUrl"), { max: 4 });
});
afterAll(() => app.close());

describe("DbReservations through BudgetGate (KOBE-120)", () => {
  it("a second gate sees the first's reservation; release and settle end it", async () => {
    const { gate: a, idle: aIdle } = gateOn(60_000);
    const { gate: b } = gateOn(60_000);
    const user = randomUUID();
    // 500 tokens per call, 1000 limit: two calls fit, the third is refused, on either gate.
    const first = await a.admit(call(user));
    const second = await b.admit(call(user));
    if (!first.ok || !second.ok) throw new Error("refused");
    // Full of holds, not of spend: wait and retry (KOBE-443 review H1).
    const held = { ok: false, status: 429, code: "too_many_calls_in_flight" };
    expect(await a.admit(call(user))).toMatchObject(held);
    expect(await b.admit(call(user))).toMatchObject(held);
    first.release?.(false);
    // The release is fire-and-forget: wait for it rather than a fixed delay (KOBE-253).
    await aIdle();
    expect((await b.admit(call(user))).ok).toBe(true);
  });

  it("settle ends a written call's reservation", async () => {
    const { gate: g, idle } = gateOn(60_000);
    const user = randomUUID();
    const c = call(user);
    const d = await g.admit(c);
    const d2 = await g.admit(call(user));
    if (!d.ok || !d2.ok) throw new Error("refused");
    d.release?.(true);
    expect(await g.admit(call(user))).toMatchObject({ ok: false });
    await idle();
    g.settle(team, [c.callId ?? ""]);
    await idle();
    expect((await g.admit(call(user))).ok).toBe(true);
  });

  it("a settled hold keeps counting until the hold passes, then expires (KOBE-120 TTL semantics)", async () => {
    const { gate: g, idle } = gateOn(60_000, 1_500);
    const user = randomUUID();
    const c = call(user);
    const d = await g.admit(c);
    const d2 = await g.admit(call(user));
    if (!d.ok || !d2.ok) throw new Error("refused");
    d.release?.(true);
    await idle();
    g.settle(team, [c.callId ?? ""]);
    await idle();
    // Still counted right after settle: the hold (1.5 s) is far longer than this check.
    expect(await g.admit(call(user))).toMatchObject({ ok: false });
    // Poll (bounded) until the hold expires on the database clock.
    const deadline = Date.now() + 10_000;
    let admitted = false;
    while (!admitted && Date.now() < deadline) {
      admitted = (await g.admit(call(user))).ok;
      if (!admitted) await new Promise((r) => setTimeout(r, 50));
    }
    expect(admitted).toBe(true);
  });

  it("a crashed replica's reservation expires on its own, even before any sweep (ac-1, ac-2)", async () => {
    const user = randomUUID();
    // A long TTL keeps the refusal below deterministic however slow the database is (KOBE-1135:
    // a 300 ms TTL ran out under load before the refusal was checked). The expiry is then
    // brought forward on the database clock instead of waiting it out.
    const { gate: crashing } = gateOn(60_000);
    const held = [call(user), call(user)];
    for (const c of held) expect((await crashing.admit(c)).ok).toBe(true);
    // The "replica" never releases. A healthy one is refused until the expiry, then admitted.
    const { gate: healthy } = gateOn(60_000);
    expect(await healthy.admit(call(user))).toMatchObject({ ok: false });
    // Call ids are UUIDs: a plain Postgres array literal needs no quoting.
    const ids = `{${held.map((c) => c.callId ?? "").join(",")}}`;
    const holds = (when: ReturnType<typeof sql>) =>
      withTeam(app.db, team, (tx) =>
        tx.execute<{ n: number }>(sql`WITH h AS (${when}) SELECT count(*)::int AS n FROM h`),
      );
    // Expire both holds now, as their TTL would: the rows stay, nothing ends or sweeps them.
    await holds(
      sql`UPDATE budget_reservations SET expires_at = clock_timestamp()
          WHERE team_id = ${team}::uuid AND call_id = ANY(${ids}::text[]) RETURNING 1`,
    );
    expect(
      await waitFor(
        async () => {
          const live = await holds(
            sql`SELECT 1 FROM budget_reservations WHERE team_id = ${team}::uuid
                AND call_id = ANY(${ids}::text[]) AND expires_at > clock_timestamp()`,
          );
          return live.rows[0]?.n === 0;
        },
        {
          description: "the crashed replica's holds to be past their expiry on the database clock",
        },
      ),
    ).toBe(true);
    expect((await healthy.admit(call(user))).ok).toBe(true);
    // Admitted while the expired rows are still there: the expiry alone frees them, no sweep.
    const left = await holds(
      sql`SELECT 1 FROM budget_reservations WHERE team_id = ${team}::uuid AND call_id = ANY(${ids}::text[])`,
    );
    expect(left.rows[0]?.n).toBe(2);
  });

  it("holds a Smart Starters call on the Workspace, never on its carrier admin (KOBE-906 ac-2)", async () => {
    const carrier = randomUUID();
    const memberLine: BudgetLine = { ...line, userId: carrier };
    const teamLine: BudgetLine = { ...line, scope: "team", limit: 100_000 };
    const reservations = new TrackedReservations(app.db, { ttlMs: 60_000, salt: "test-salt" });
    const g = new BudgetGate(
      {
        load: async () => ({ lines: [memberLine, teamLine], requestsPerMinute: 10_000 }),
        prices: async () => new Map(),
      },
      { ttlMs: 1_000, reservations },
    );
    const starters: CallContext = { ...call(carrier), purpose: "smart_starters" };
    const held = await g.admit(starters);
    if (!held.ok) throw new Error("refused");
    // The hold is the Workspace's: the carrier's own line (1000 tokens, 500 a call) still takes
    // two calls of theirs while the Smart Starters call is in flight.
    expect((await g.admit(call(carrier))).ok).toBe(true);
    expect((await g.admit(call(carrier))).ok).toBe(true);
    const rows = await withTeam(app.db, team, (tx) =>
      tx.execute<{ user_id: string }>(
        sql`SELECT user_id::text FROM budget_reservations WHERE call_id = ${starters.callId ?? ""}`,
      ),
    );
    expect(rows.rows).toEqual([{ user_id: WORKSPACE_SPEND_USER_ID }]);
    held.release?.(false);
    await reservations.idle();
  });

  it("measures the added latency of a reserve and an end (printed, not asserted)", async () => {
    const store = new DbReservations(app.db, { ttlMs: 60_000, salt: "test-salt" });
    const n = 100;
    const user = randomUUID();
    const pingMs: number[] = [];
    for (let i = 0; i < n; i++) {
      const t = performance.now();
      await app.db.execute(sql`SELECT 1`);
      pingMs.push(performance.now() - t);
    }
    const reserveMs: number[] = [];
    const endMs: number[] = [];
    for (let i = 0; i < n; i++) {
      const callId = randomUUID();
      let t = performance.now();
      await store.reserve({
        teamId: team,
        userId: user,
        callId,
        cost: { usd: 0, tokens: 1 },
        lines: [{ ...line, limit: 1e9 }],
      });
      reserveMs.push(performance.now() - t);
      t = performance.now();
      await store.end(team, [callId]);
      endMs.push(performance.now() - t);
    }
    const p = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length * q)];
    console.info(
      `KOBE-120 latency over ${n} calls: SELECT 1 p50 ${p(pingMs, 0.5)?.toFixed(2)} ms; reserve p50 ${p(reserveMs, 0.5)?.toFixed(2)} ms, p95 ${p(reserveMs, 0.95)?.toFixed(2)} ms; end p50 ${p(endMs, 0.5)?.toFixed(2)} ms, p95 ${p(endMs, 0.95)?.toFixed(2)} ms`,
    );
    expect(reserveMs).toHaveLength(n);
  });
});
