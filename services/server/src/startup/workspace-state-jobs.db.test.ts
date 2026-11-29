import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { quoteIdent, TEAM_TABLES, withTeam, type KaijuTx, type TeamState } from "@kaiju/db";
import { logger } from "../logger.js";
import { FakeBifrost } from "../models/testing/fake-bifrost.js";
import { openHarness, type Harness } from "../testing/harness.js";
import { MemoryObjects } from "../testing/memory-objects.js";
import { serverJobs, type ServerJob } from "./jobs.js";

/**
 * KOBE-789 (spec delete-workspace §12, ac-3): every server job's pass (`serverJobs`, the list a
 * replica starts, with every optional job configured) runs against four Workspaces, one in each
 * state, each seeded with a row in every team table (the probe fixtures) and aged by 400 days, so
 * that whatever a job sweeps, expires, sends or deletes is due. A Workspace that is not `active`
 * must come out unchanged; the active one must change (proof that the seed gives the jobs work).
 * A new job is covered as soon as it is in `serverJobs`; one that writes to a Workspace in
 * deletion fails here until its walker filters on the state (or is listed below with a reason).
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
 * walker's choice is in docs/ledger/KOBE-789.md). Nothing here for `deleting` or `deleted`.
 */
const PENDING_WRITES_ALLOWED: Readonly<Record<string, string>> = {
  // The notification email sweep marks queued emails sent: the deletion notices (§5.4: at
  // approval, 7 days and 1 day before) are mailed during the grace period.
  notification_emails: "notification-emails sweep delivers notices during the grace period",
};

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

function jobs(): ServerJob[] {
  return serverJobs({
    deps: h.deps,
    logger,
    auditForwarding: {
      syslog: { host: "127.0.0.1", port: 9, tls: false },
      otlp: { url: "http://127.0.0.1:9/v1/logs", headers: {} },
    },
    retention: { hourUtc: new Date().getUTCHours(), paused: false, uploadOrphanHours: 24 },
    connectorRefreshSeconds: 3600,
    models: {
      admin: new FakeBifrost(),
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
  });
}

beforeAll(async () => {
  h = await openHarness({
    egressHeaderSecrets: ["e".repeat(48)],
    blobs: { objects: new MemoryObjects(), prefix: "kaiju/" },
  });
  // The guard needs a Site owner for nothing here (states are set directly), but the jobs that
  // mail Site admins should find one.
  await h.createUser("owner@ws-jobs.test", "owner");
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
  // The guard's steps (request, approval, grace) are DW-1's tests; here only the state matters.
  for (const [state, id] of Object.entries(byState)) {
    await asReplica(`UPDATE teams SET state = $2 WHERE id = $1`, [id, state]);
  }
}, 300_000);

afterAll(async () => {
  await h?.close();
});

describe("server jobs and the Workspace state (KOBE-789, ac-3)", () => {
  it("write nothing to a Workspace that is not active; the active one gets their work", async () => {
    const before = new Map<TeamState, Map<string, string[]>>();
    for (const [state, id] of Object.entries(byState) as [TeamState, string][]) {
      before.set(state, await snapshot(id));
    }
    const list = jobs();
    expect(list.map((j) => j.name)).toEqual(
      expect.arrayContaining(["retention", "model-gateway-sync", "skill-default-sync"]),
    );
    for (const job of list) {
      await job.once().catch((err: unknown) => {
        throw new Error(`${job.name} failed: ${String(err)}`, { cause: err });
      });
    }
    const changed = new Map<TeamState, string[]>();
    for (const [state, id] of Object.entries(byState) as [TeamState, string][]) {
      const prior = before.get(state);
      if (!prior) throw new Error(state);
      changed.set(state, changedTables(prior, await snapshot(id)));
    }
    expect(changed.get("active")?.length, "the seed gave the jobs nothing to do").toBeGreaterThan(
      0,
    );
    expect(changed.get("pending_deletion")?.filter((t) => !(t in PENDING_WRITES_ALLOWED))).toEqual(
      [],
    );
    expect(changed.get("deleting")).toEqual([]);
    expect(changed.get("deleted")).toEqual([]);
  });
});
