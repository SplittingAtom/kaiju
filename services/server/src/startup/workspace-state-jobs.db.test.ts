import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { pino, symbols } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  quoteIdent,
  TEAM_TABLES,
  teamsInStates,
  withTeam,
  WORKING_TEAM_STATES,
  type KaijuTx,
  type TeamState,
} from "@kaiju/db";
import { logger } from "../logger.js";
import { gatewayTeamName } from "../models/desired.js";
import { FakeBifrost } from "../models/testing/fake-bifrost.js";
import { createSandboxProvider } from "../sandbox/provider.js";
import { createSandboxLifecycle } from "../sandbox-lifecycle/index.js";
import { SchedulerRunner } from "../scheduler/runner.js";
import { createFakeKube } from "../testing/fake-kube.js";
import { openHarness, type Harness } from "../testing/harness.js";
import { MemoryObjects } from "../testing/memory-objects.js";
import { SETTINGS, gateFor, seedCluster } from "../testing/sandbox-fixtures.js";
import { collectAll } from "../workspace-sync/gc.js";
import { serverJobs } from "./jobs.js";

/**
 * KOBE-789 (spec delete-workspace §12, ac-3): every server job's pass (`serverJobs`, the list a
 * replica starts, with every optional job configured) runs against four Workspaces, one in each
 * state, each seeded with a row in every team table (the probe fixtures) and aged by 400 days, so
 * that whatever a job sweeps, expires, sends or deletes is due. A Workspace that is not `active`
 * must come out unchanged (but for the deleting one's rows, which the deletion job deletes,
 * KOBE-793); the active one must change (proof that the seed gives the jobs work).
 * A new job is covered as soon as it is in `serverJobs`; one that writes to a Workspace in
 * deletion fails here until its walker filters on the state (or is listed below with a reason).
 *
 * Besides the team tables (snapshotted after every job, so a failure names the job): the fake
 * Bifrost (no team or virtual key of a non-active Workspace), the object store (no key under a
 * non-active Workspace's id changes), the server log (no job logs an error naming a non-active
 * Workspace; errors about the active one are listed with their reason). The process jobs that
 * are not `ServerJob`s and walk every team run in the same pass: the run orchestrator's sweep (its
 * timer is off, KOBE-1105), the sandbox wire's lost-sandbox sweep (its timer is off, KOBE-1136), the
 * scheduler tick (a recording
 * run orchestrator: nothing submitted for a non-active Workspace), the team reconcile (fake kube,
 * the DB-backed `activeTeams` the runtime wires), the hibernation sweep and the workspace blob GC.
 */
let h: Harness;
const byState: Record<TeamState, string> = {
  active: randomUUID(),
  pending_deletion: randomUUID(),
  deleting: randomUUID(),
  deleted: randomUUID(),
};

/**
 * Team tables a job may still write in a Workspace pending deletion, with the reason (the
 * walker's choice is in docs/ledger/KOBE-789.md). Nothing here for `deleting` (only the deletion
 * job writes there, listed below) or `deleted`.
 */
const PENDING_WRITES_ALLOWED: Readonly<Record<string, readonly string[]>> = {
  // Scheduled-run emails still go out in the grace period (deletion notices are mailed directly
  // by the workspace-deletion-notices job, KOBE-790, not through this outbox).
  "notification-emails": ["notification_emails"],
  // Review L6: open approvals expire, lost runs fail (the safe direction; no thread "running" for
  // 30 days).
  approvals: ["approvals", "runs", "run_events", "thread_entries", "threads"],
  // Review L5: a departed member's stored connector credential is removed at once.
  offboarding: ["connector_grants"],
  // KOBE-790: the approval's stops, repeated (runs cancelled with their events, entries and app
  // results; schedules paused; run tokens, invitations, approvals and egress requests closed),
  // and the members' deletion notices.
  "workspace-deletion-notices": [
    "runs",
    "run_events",
    "thread_entries",
    "threads",
    "thread_app_results",
    "approvals",
    "run_tokens",
    "schedules",
    "team_invitations",
    "egress_requests",
    "notifications",
  ],
  // Idle sandboxes are hibernated (the safe direction); nothing is reclaimed or rebuilt.
  hibernation: ["sandboxes"],
};

/**
 * The one job that writes a Workspace in `deleting`: the deletion job itself (KOBE-793), which
 * deletes its rows (queueing their object keys) and its two object prefixes (KOBE-794), and records
 * its progress on the `teams` row. It
 * must leave the pending and deleted ones alone like every other job.
 */
const DELETING_WRITES_ALLOWED: Readonly<Record<string, readonly string[]>> = {
  "workspace-deletion": [...TEAM_TABLES, "teams"],
};

/**
 * Error logs a job may write about the ACTIVE Workspace in this seed (probe rows are not real
 * data for every job), each with the reason. An error naming a non-active one always fails.
 */
const ACTIVE_ERRORS_ALLOWED: readonly RegExp[] = [
  // The probe's conversion row has no plan (null): the resume refuses it, as it should.
  /"type":"ZodError".*expected object, received null/s,
  // The probe's pending connector input request has no stored card (no connector name): the
  // sweep cannot write its cancel event, as it should not (KOBE-1025).
  /elicitation\.resolved.*connector/s,
  // The probe's skill versions name bundles nobody stored: the recompute reports them.
  /skills: stored bundle unreadable during recompute/,
];

type Fixture = (tx: KaijuTx, teamId: string) => Promise<void>;

/** The cross-team probe's fixtures (packages/db, not built into dist): one row per team table. */
async function probeFixtures(): Promise<Readonly<Record<string, Fixture>>> {
  const path = fileURLToPath(
    new URL("../../../../packages/db/src/testing/probe-fixtures/index.ts", import.meta.url),
  );
  const mod = (await import(path)) as { PROBE_FIXTURES: Readonly<Record<string, Fixture>> };
  return mod.PROBE_FIXTURES;
}

async function asReplica(sql: string, params: unknown[] = []): Promise<void> {
  await h.admin.query(`SET session_replication_role = replica`);
  try {
    await h.admin.query(sql, params);
  } finally {
    await h.admin.query(`SET session_replication_role = origin`);
  }
}

/** Every timestamp of the four Workspaces' rows moves 400 days back: everything is due. */
async function age(): Promise<void> {
  const ids = Object.values(byState);
  const { rows } = await h.admin.query<{ table: string; column: string }>(
    `SELECT c.table_name AS table, c.column_name AS column
       FROM information_schema.columns c
      WHERE c.table_schema = 'public' AND c.table_name = ANY($1)
        AND c.data_type IN ('timestamp with time zone', 'timestamp without time zone', 'date')
      ORDER BY 1, 2`,
    [[...TEAM_TABLES]],
  );
  const byTable = new Map<string, string[]>();
  for (const r of rows) byTable.set(r.table, [...(byTable.get(r.table) ?? []), r.column]);
  for (const [table, columns] of byTable) {
    const set = columns
      .map((c) => `${quoteIdent(c)} = ${quoteIdent(c)} - interval '400 days'`)
      .join(", ");
    await asReplica(`UPDATE ${quoteIdent(table)} SET ${set} WHERE team_id = ANY($1)`, [ids]);
  }
}

/** Every team table's rows of one Workspace, plus its `teams` row, as sorted JSON text. */
async function snapshot(teamId: string): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const table of [...TEAM_TABLES, "teams"]) {
    const where = table === "teams" ? "id" : "team_id";
    const res = await h.admin.query<{ r: string }>(
      `SELECT to_jsonb(t)::text AS r FROM ${quoteIdent(table)} t WHERE ${where} = $1 ORDER BY 1`,
      [teamId],
    );
    out.set(
      table,
      res.rows.map((r) => r.r),
    );
  }
  return out;
}

function changedTables(before: Map<string, string[]>, after: Map<string, string[]>): string[] {
  return [...before.keys()].filter(
    (t) => JSON.stringify(before.get(t)) !== JSON.stringify(after.get(t)),
  );
}

const bifrost = new FakeBifrost();
const objects = new MemoryObjects();

/** The process's own passes that walk every team but are not `ServerJob`s (see the header). */
function processPasses(submitted: string[]): { name: string; once: () => Promise<unknown> }[] {
  const db = h.deps.database.db;
  const scheduler = new SchedulerRunner({
    db,
    graceMs: 3_600_000,
    runs: {
      submitMessage: (actor, ...rest) => {
        submitted.push(actor.team_id);
        return h.deps.runs.submitMessage(actor, ...rest);
      },
      cancelScheduledRuns: (...args) => h.deps.runs.cancelScheduledRuns(...args),
    },
  });
  const kube = createFakeKube();
  seedCluster(kube);
  const gate = gateFor(kube);
  const unchecked = createSandboxProvider({ kube, isolation: gate, settings: SETTINGS });
  const provider = createSandboxProvider({
    kube,
    isolation: gate,
    settings: SETTINGS,
    activeTeams: (ids) => teamsInStates(db, ids, WORKING_TEAM_STATES),
  });
  const lifecycle = createSandboxLifecycle({
    db,
    idleMinutes: 15,
    provider: {
      wakeSandbox: () => Promise.reject(new Error("no wakes in this test")),
      hibernateSandbox: () => Promise.resolve("suspended" as const),
    },
  });
  return [
    { name: "scheduler", once: () => scheduler.tick() },
    // The run orchestrator's sweep (every replica, on a timer): lost starts, stops, stalled queues.
    { name: "run-sweep", once: () => h.deps.runs.sweep() },
    // The sandbox wire's lost-sandbox sweep (every replica, on a timer): lost runs, expired commands.
    { name: "sandbox-sweep", once: () => h.deps.sandboxWire.sweep() },
    {
      name: "team-reconciler",
      once: async () => {
        // Every Workspace had a namespace before its deletion was approved.
        const verified = await gate.require();
        for (const id of Object.values(byState))
          await unchecked.ensureTeam({ id, slug: `j-${id.slice(0, 8)}` }, verified);
        reconciled = await provider.reconcileTeams();
      },
    },
    { name: "hibernation", once: () => lifecycle.sweep() },
    {
      name: "workspace-gc",
      once: () =>
        collectAll(
          db,
          objects,
          { prefix: "kaiju/", blobGraceMs: 0, tombstoneTtlMs: 0, batch: 100, budgetMs: 10_000 },
          logger,
        ),
    },
  ];
}
let reconciled: { converged: number; skipped: number } | undefined;

/** Error lines the server log gets meanwhile (the root logger's stream, children included). */
function captureErrors(): { lines: string[]; stop: () => void } {
  const target = logger as unknown as Record<symbol, { write(s: string): unknown }>;
  const original = target[symbols.streamSym];
  if (!original) throw new Error("pino stream not found");
  const lines: string[] = [];
  const tee = Object.create(original) as { write(s: string): unknown };
  tee.write = (line: string) => {
    if ((JSON.parse(line) as { level: number }).level >= (pino.levels.values.error ?? 50))
      lines.push(line);
    return original.write(line);
  };
  target[symbols.streamSym] = tee;
  return { lines, stop: () => (target[symbols.streamSym] = original) };
}

/** Object keys under a Workspace's id, with their content. */
const keysOf = (teamId: string) =>
  JSON.stringify(
    objects
      .keys()
      .filter((k) => k.includes(teamId))
      .sort()
      .map((k) => [k, objects.objects.get(k)?.toString("base64")]),
  );

/** One object under each Workspace, and one at every text `*key*` value of its rows. */
async function seedObjects(): Promise<void> {
  const put = (key: string) => objects.put(key, Readable.from([Buffer.from(key)]), key.length);
  for (const id of Object.values(byState)) {
    await put(`kaiju/teams/${id}/probe.bin`);
    await put(`kaiju/workspaces/${id}/probe.bin`);
  }
  const { rows } = await h.admin.query<{ table: string; column: string }>(
    `SELECT table_name AS table, column_name AS column FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = ANY($1) AND column_name LIKE '%key%'
        AND data_type = 'text'`,
    [[...TEAM_TABLES]],
  );
  for (const { table, column } of rows) {
    const res = await h.admin.query<{ v: string | null; t: string }>(
      `SELECT ${quoteIdent(column)} AS v, team_id::text AS t FROM ${quoteIdent(table)}
        WHERE team_id = ANY($1)`,
      [Object.values(byState)],
    );
    for (const { v, t } of res.rows) if (v) await put(v.includes(t) ? v : `kaiju/teams/${t}/${v}`);
  }
}

beforeAll(async () => {
  h = await openHarness({
    egressHeaderSecrets: ["e".repeat(48)],
    blobs: { objects, prefix: "kaiju/" },
    // KOBE-1105: no run sweep on a timer. It fired while beforeAll seeded (every Workspace still
    // `active`) or between two jobs, and its passes (and the stops and promotions it tracks)
    // landed run, event, entry, thread, app-result and run-token writes on whichever job ran
    // next. The sweep runs once below as the `run-sweep` pass instead.
    runs: { sweep: false },
    // KOBE-1136: nor the sandbox wire's lost-sandbox sweep (every 10 s, jittered). A tick just
    // before the states were set saw every Workspace `active`, interrupted their aged runs (the
    // probe's lease has no live connection) and ended them through a run-ended hook it does not
    // wait for: the run, event, command and thread writes landed in the first job's snapshot. It
    // runs once below as the `sandbox-sweep` pass instead.
    sandboxWire: { sweep: false },
  });
  // The guard needs a Site owner for nothing here (states are set directly), but the jobs that
  // mail Site admins should find one.
  const ownerId = await h.createUser("owner@ws-jobs.test", "owner");
  const fixtures = await probeFixtures();
  for (const [state, id] of Object.entries(byState)) {
    await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, $3)`, [
      id,
      `j-${id.slice(0, 8)}`,
      `Jobs ${state}`,
    ]);
    for (const table of TEAM_TABLES) {
      const fixture = fixtures[table];
      if (!fixture) throw new Error(`no probe fixture for ${table}`);
      await withTeam(h.deps.database.db, id, (tx) => fixture(tx, id));
    }
  }
  await age();
  await seedObjects();
  // The guard's steps (request, approval, grace) are DW-1's tests; here only the state matters.
  for (const [state, id] of Object.entries(byState)) {
    await asReplica(`UPDATE teams SET state = $2 WHERE id = $1`, [id, state]);
    // The pending one was approved (KOBE-790 review I5), so the deletion notices job acts on it.
    if (state === "pending_deletion") {
      await asReplica(
        `UPDATE teams SET deletion_requested_by = $2, deletion_requested_at = now(),
                deletion_reason = 'probe', deletion_rule = 'two_admins', deletion_approved_by = $2,
                deletion_approved_at = now(), delete_after = now() + interval '30 days'
          WHERE id = $1`,
        [id, ownerId],
      );
    }
  }
}, 300_000);

afterAll(async () => {
  await h?.close();
});

describe("server jobs and the Workspace state (KOBE-789, ac-3)", () => {
  it("write nothing to a Workspace that is not active; the active one gets their work", async () => {
    const states = Object.entries(byState) as [TeamState, string][];
    const snap = async () =>
      new Map(await Promise.all(states.map(async ([s, id]) => [s, await snapshot(id)] as const)));
    const objectsBefore = new Map(states.map(([s, id]) => [s, keysOf(id)]));
    const submitted: string[] = [];
    const list = [
      ...serverJobs({
        deps: h.deps,
        logger,
        auditForwarding: {
          syslog: { host: "127.0.0.1", port: 9, tls: false },
          otlp: { url: "http://127.0.0.1:9/v1/logs", headers: {} },
        },
        retention: { hourUtc: new Date().getUTCHours(), paused: false, uploadOrphanHours: 24 },
        connectorRefreshSeconds: 3600,
        models: {
          admin: bifrost,
          config: {
            bifrostUrl: "http://bifrost.invalid",
            adminUsername: "admin",
            adminPassword: "p".repeat(32),
            providerKeySecrets: ["k".repeat(48)],
            virtualKeySecrets: ["v".repeat(48)],
            allowUnsafeEndpoints: false,
            syncIntervalMs: 3_600_000,
          },
        },
      }),
      ...processPasses(submitted),
    ];
    expect(list.map((j) => j.name)).toEqual(
      expect.arrayContaining([
        "retention",
        "model-gateway-sync",
        "skill-default-sync",
        "scheduler",
      ]),
    );
    const activeChanged = new Set<string>();
    const problems: string[] = [];
    const errors = captureErrors();
    try {
      // Whatever the seed left in flight settles before the first snapshot.
      await h.deps.background.idle();
      await h.deps.runs.idle();
      let before = await snap();
      for (const job of list) {
        const logged = errors.lines.length;
        await job.once().catch((err: unknown) => {
          throw new Error(`${job.name} failed: ${String(err)}`, { cause: err });
        });
        // Work a job left in the background (mail, hints, and the run orchestrator's tracked
        // starts and stops, e.g. the queue an expired approval advances) counts as the job's.
        await h.deps.background.idle();
        await h.deps.runs.idle();
        const after = await snap();
        for (const [state] of states) {
          const changed = changedTables(
            before.get(state) ?? new Map(),
            after.get(state) ?? new Map(),
          );
          if (state === "active") {
            changed.forEach((t) => activeChanged.add(`${job.name}: ${t}`));
            continue;
          }
          const allowed =
            state === "pending_deletion"
              ? (PENDING_WRITES_ALLOWED[job.name] ?? [])
              : state === "deleting"
                ? (DELETING_WRITES_ALLOWED[job.name] ?? [])
                : [];
          for (const t of changed.filter((t) => !allowed.includes(t)))
            problems.push(`${job.name} wrote ${t} in the ${state} Workspace`);
        }
        for (const line of errors.lines.slice(logged)) {
          const named = states.find(([s, id]) => s !== "active" && line.includes(id));
          if (named) problems.push(`${job.name} logged an error about ${named[0]}: ${line}`);
          else if (!ACTIVE_ERRORS_ALLOWED.some((r) => r.test(line)))
            problems.push(`${job.name} logged an error: ${line}`);
        }
        before = after;
      }
    } finally {
      errors.stop();
    }
    expect(problems).toEqual([]);
    expect(activeChanged.size, "the seed gave the jobs nothing to do").toBeGreaterThan(0);
    // The deletion job emptied the deleting Workspace's tables (steps 1-11, and the release
    // queue in the object storage step, KOBE-794).
    const left = [...(await snapshot(byState.deleting))].filter(
      ([t, rows]) => t !== "teams" && rows.length > 0,
    );
    expect(left.map(([t]) => t)).toEqual([]);
    for (const [state, id] of states) {
      if (state === "active") continue;
      if (state !== "deleting") {
        expect(keysOf(id), `objects of the ${state} Workspace`).toBe(objectsBefore.get(state));
        continue;
      }
      // KOBE-794: its two prefixes are emptied; every other key naming it is left alone.
      const roots = [`kaiju/teams/${id}/`, `kaiju/skills/teams/${id}/`];
      const inRoots = (k: string) => roots.some((r) => k.startsWith(r));
      const before = JSON.parse(objectsBefore.get(state) ?? "[]") as [string, string][];
      expect(
        before.some(([k]) => inRoots(k)),
        "the seed put objects in its prefixes",
      ).toBe(true);
      expect(keysOf(id), "objects of the deleting Workspace").toBe(
        JSON.stringify(before.filter(([k]) => !inRoots(k))),
      );
    }
    // The model sync ran for the active Workspace only.
    const teamNames = [...bifrost.teams.values()].map((t) => t.name);
    expect(teamNames).toContain(gatewayTeamName(byState.active));
    for (const [state, id] of states) {
      if (state === "active") continue;
      expect(teamNames, state).not.toContain(gatewayTeamName(id));
      expect(
        [...bifrost.virtualKeys.values()].filter((v) => v.name.includes(id)),
        state,
      ).toEqual([]);
    }
    expect(submitted.filter((t) => t !== byState.active)).toEqual([]);
    expect(reconciled).toMatchObject({ converged: 1, skipped: 3 });
  });
});
