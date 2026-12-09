import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openHarness, type Harness } from "../../../testing/harness.js";
import type { SystemCheckContext } from "../../checks.js";
import { HealthMemory } from "../compute/sources.js";
import { sandboxPodsCheck as podsCheck, sandboxWakesCheck } from "../compute/sandboxes.js";
import { volumeLossCheck } from "./volumes.js";
import { fakeReader, kubeError } from "../../../testing/cluster-health.js";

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

describe("an unread namespace (review of #880)", () => {
  it("warns after 10 minutes unless its Workspace is being deleted (teams.state)", async () => {
    const active = `ua${randomUUID().slice(0, 6)}`;
    const deleting = `ud${randomUUID().slice(0, 6)}`;
    await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, $2)`, [
      randomUUID(),
      active,
    ]);
    // Only the teams guard may set `deleting`; a fixture skips the triggers, as cli-resume does.
    await h.admin.query(`SET session_replication_role = replica`);
    try {
      await h.admin.query(
        `INSERT INTO teams (id, slug, name, state) VALUES ($1, $2, $2, 'deleting')`,
        [randomUUID(), deleting],
      );
    } finally {
      await h.admin.query(`SET session_replication_role = origin`);
    }
    const teams = [
      { namespace: "kaiju-team-ok", slug: "ok" },
      { namespace: `kaiju-team-${active}`, slug: active },
      { namespace: `kaiju-team-${deleting}`, slug: deleting },
    ];
    const memory = new HealthMemory();
    const kube = fakeReader({
      teams,
      teamPods: {
        "kaiju-team-ok": [],
        [`kaiju-team-${active}`]: kubeError(403),
        [`kaiju-team-${deleting}`]: kubeError(403),
      },
    });
    const at = (minutes: number): SystemCheckContext => ({
      db: h.deps.database.db,
      now: new Date(NOW.getTime() + minutes * 60_000),
      cluster: { memory, kube },
    });
    await podsCheck.run(at(0));
    expect(await podsCheck.run(at(11))).toEqual({
      status: "yellow",
      label: `No failed or stuck sandbox pods (2 Workspaces not read; ${active} for over 10 minutes)`,
      value: "0",
    });
  });
});
