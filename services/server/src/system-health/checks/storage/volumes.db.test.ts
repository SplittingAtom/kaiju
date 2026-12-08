import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openHarness, type Harness } from "../../../testing/harness.js";
import type { SystemCheckContext } from "../../checks.js";
import { HealthMemory } from "../compute/sources.js";
import { sandboxWakesCheck } from "../compute/sandboxes.js";
import { volumeLossCheck } from "./volumes.js";

/**
 * KOBE-929 (SH-2 ac-1, ac-3): the two SH-2 checks that read Postgres, against the real schema:
 * `volume_loss` (KOBE-739's record on `sandboxes`, per Workspace under its RLS) and
 * `sandbox_wakes` (the KOBE-636 wake failures in the Site audit log).
 */
let h: Harness;
beforeAll(async () => {
  h = await openHarness();
});
afterAll(async () => {
  await h?.close();
});

const NOW = new Date("2030-01-01T12:00:00Z");
const ctx = (): SystemCheckContext => ({
  db: h.deps.database.db,
  now: NOW,
  cluster: { memory: new HealthMemory(), volumeLossGraceMinutes: 30 },
});

async function teamWithSandbox(lostMinutesAgo: number | null, state = "hibernated") {
  const team = randomUUID();
  const slug = `vl${team.slice(0, 6)}`;
  await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, $2)`, [team, slug]);
  const user = await h.createUser(`${slug}@sh2.test`);
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member')`,
    [team, user],
  );
  const since =
    lostMinutesAgo === null
      ? null
      : new Date(NOW.getTime() - lostMinutesAgo * 60_000).toISOString();
  await h.admin.query(
    `INSERT INTO sandboxes (team_id, user_id, sandbox_id, state, volume_lost_since, volume_lost_seen_at)
     VALUES ($1, $2, $3, $4, $5, $5)`,
    [team, user, randomUUID(), state, since],
  );
  return slug;
}

describe("volume_loss", () => {
  it("is green, then yellow while a node is down, then red past the grace period", async () => {
    await teamWithSandbox(null);
    // Offboarded sandboxes do not count.
    await teamWithSandbox(120, "destroyed");
    expect(await volumeLossCheck.run(ctx())).toEqual({
      status: "green",
      label: "No lost workspace volumes",
      value: "0",
    });
    const down = await teamWithSandbox(10);
    expect(await volumeLossCheck.run(ctx())).toEqual({
      status: "yellow",
      label: `1 workspace volume on a node not answering, in ${down}`,
      value: "0",
    });
    const lost = await teamWithSandbox(45);
    expect(await volumeLossCheck.run(ctx())).toEqual({
      status: "red",
      label: `1 workspace volume lost in ${lost}`,
      value: "1",
    });
  });
});

describe("sandbox_wakes", () => {
  it("counts the last hour's wake failures whose pod ended", async () => {
    // The audit log stamps `at` itself (append-only trigger): measured from the real clock.
    const now = (minutes = 0) => ({ ...ctx(), now: new Date(Date.now() + minutes * 60_000) });
    const wake = (cause: string) =>
      h.admin.query(
        `INSERT INTO audit_log (actor_kind, action, team_id, target)
         VALUES ('system', 'sandbox.wake_stalled', $1, $2)`,
        [randomUUID(), JSON.stringify({ cause, sandboxId: randomUUID() })],
      );
    expect((await sandboxWakesCheck.run(now())).status).toBe("green");
    await wake("pod_failed");
    await wake("volume_quota"); // another cause
    expect(await sandboxWakesCheck.run(now())).toEqual({
      status: "yellow",
      label: "1 wake failed in the last hour: the sandbox pod ended",
      value: "1",
    });
    // An hour later it no longer counts.
    expect((await sandboxWakesCheck.run(now(61))).status).toBe("green");
  });
});
