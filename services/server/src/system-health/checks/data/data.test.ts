import { describe, expect, it } from "vitest";
import { DEFAULT_THRESHOLDS as T } from "../../thresholds.js";
import { rateAuditChain } from "./audit-chain.js";
import { backupAgeCheck, pgReplicationCheck, rateBackups, rateReplication } from "./cnpg.js";
import { backupsOf, clusterOf } from "./cnpg-reader.js";
import {
  nextSamples,
  parseSamples,
  rateConnections,
  rateLongTx,
  rateMigrations,
  rateSize,
  weekAgoSample,
} from "./postgres.js";

// KOBE-930 (SH-3 ac-1): the Database card's ratings from their facts.
const NOW = new Date("2026-12-08T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const H = 3_600_000;

describe("pg_connections", () => {
  it("rates the share of max_connections", () => {
    expect(rateConnections({ used: 10, max: 100 }, T)).toEqual({
      status: "green",
      label: "10 of 100 connections in use",
      value: "10 %",
    });
    expect(rateConnections({ used: 75, max: 100 }, T).status).toBe("yellow");
    expect(rateConnections({ used: 90, max: 100 }, T).status).toBe("red");
    expect(rateConnections({ used: 1, max: 0 }, T).status).toBe("unknown");
  });
});

describe("pg_size", () => {
  it("keeps one sample a day for 8 days and finds the one a week old", () => {
    let s = parseSamples(undefined);
    for (let d = 10; d >= 0; d--) s = nextSamples(s, ago(d * 24 * H), 100 + d);
    expect(s).toHaveLength(9);
    expect(s[0]?.day).toBe("2026-11-30");
    expect(nextSamples(s, NOW, 1).filter((x) => x.day === "2026-12-08")).toEqual([
      { day: "2026-12-08", bytes: 1 },
    ]);
    expect(weekAgoSample(s, NOW)).toEqual({ day: "2026-12-01", bytes: 107 });
    expect(parseSamples("not json")).toEqual([]);
    expect(parseSamples('[{"day":"x","bytes":1},{"day":"2026-12-01","bytes":5}]')).toEqual([
      { day: "2026-12-01", bytes: 5 },
    ]);
  });

  it("warns on weekly growth over the threshold, never red", () => {
    const gb = 1024 ** 3;
    expect(rateSize({ bytes: 2 * gb, weekAgo: null }, T)).toEqual({
      status: "green",
      label: "2.0 GB; weekly growth not known yet",
      value: "2.0 GB",
    });
    expect(rateSize({ bytes: 11 * gb, weekAgo: { day: "d", bytes: 10 * gb } }, T)).toMatchObject({
      status: "green",
      label: "11 GB, +10 % in 7 days",
    });
    expect(rateSize({ bytes: 100 * gb, weekAgo: { day: "d", bytes: 10 * gb } }, T).status).toBe(
      "yellow",
    );
  });
});

describe("pg_long_tx", () => {
  it("is unknown without pg_read_all_stats", () => {
    expect(rateLongTx({ visible: false }, T)).toEqual({
      status: "unknown",
      label: "Needs pg_read_all_stats",
    });
  });
  it("rates the oldest open transaction", () => {
    expect(rateLongTx({ visible: true, oldestMs: null }, T).status).toBe("green");
    expect(rateLongTx({ visible: true, oldestMs: 60_000 }, T).status).toBe("green");
    expect(rateLongTx({ visible: true, oldestMs: 6 * 60_000 }, T)).toEqual({
      status: "yellow",
      label: "Oldest open transaction: 6 min",
      value: "6 min",
    });
    expect(rateLongTx({ visible: true, oldestMs: 31 * 60_000 }, T).status).toBe("red");
  });
});

describe("migrations", () => {
  it("is red behind, yellow ahead, green level, unknown unreadable", () => {
    expect(rateMigrations({ known: true, applied: 1, bundled: 2 }).status).toBe("red");
    expect(rateMigrations({ known: true, applied: 3, bundled: 2 }).status).toBe("yellow");
    expect(rateMigrations({ known: true, applied: 2, bundled: 2 }).status).toBe("green");
    expect(rateMigrations({ known: false }).status).toBe("unknown");
  });
});

describe("pg_replication and backup_age (CNPG)", () => {
  const cluster = (instances: number, readyInstances: number) =>
    ({ available: true, value: { instances, readyInstances } }) as const;
  it("rates ready instances", () => {
    expect(rateReplication(undefined)).toEqual({
      status: "not_configured",
      label: "External Postgres or CNPG reads off",
    });
    // CNPG reads set up but no reader (no Kubernetes access): a probe that cannot answer.
    expect(rateReplication(undefined, true)).toEqual({
      status: "unknown",
      label: "Not visible to Kaiju",
    });
    expect(rateReplication({ available: false, reason: "forbidden" })).toEqual({
      status: "unknown",
      label: "Kaiju has no permission to read the database cluster",
    });
    expect(rateReplication(cluster(3, 3))).toEqual({
      status: "green",
      label: "3 of 3 instances ready",
      value: "3 of 3",
    });
    expect(rateReplication(cluster(3, 2)).status).toBe("yellow");
    expect(rateReplication(cluster(3, 1)).status).toBe("red");
    expect(rateReplication(cluster(1, 1)).status).toBe("green");
    expect(rateReplication(cluster(1, 0)).status).toBe("red");
  });

  it("reads the cluster and its own backups, newest first", () => {
    expect(clusterOf({ spec: { instances: 2 }, status: { readyInstances: 1 } })).toEqual({
      instances: 2,
      readyInstances: 1,
    });
    const items = [
      {
        spec: { cluster: { name: "kaiju-pg" } },
        status: { phase: "completed", stoppedAt: ago(30 * H).toISOString() },
      },
      {
        spec: { cluster: { name: "kaiju-pg" } },
        status: { phase: "failed", stoppedAt: ago(H).toISOString() },
      },
      {
        spec: { cluster: { name: "other" } },
        status: { phase: "completed", stoppedAt: NOW.toISOString() },
      },
    ];
    expect(backupsOf(items, "kaiju-pg").map((b) => b.phase)).toEqual(["failed", "completed"]);
  });

  const backups = (...b: { phase: string; at: Date | null }[]) =>
    ({ available: true, value: b }) as const;
  it("rates the last backup", () => {
    expect(rateBackups(undefined, NOW, T)).toEqual({
      status: "not_configured",
      label: "External Postgres or CNPG reads off",
    });
    expect(rateBackups(undefined, NOW, T, true)).toEqual({
      status: "unknown",
      label: "Not visible to Kaiju",
    });
    expect(rateBackups(backups({ phase: "completed", at: ago(2 * H) }), NOW, T)).toEqual({
      status: "green",
      label: "Last backup completed 2 h ago",
      value: "2 h",
    });
    expect(rateBackups(backups({ phase: "completed", at: ago(27 * H) }), NOW, T).status).toBe(
      "yellow",
    );
    expect(rateBackups(backups({ phase: "completed", at: ago(73 * H) }), NOW, T).status).toBe(
      "red",
    );
    expect(
      rateBackups(
        backups({ phase: "failed", at: ago(H) }, { phase: "completed", at: ago(2 * H) }),
        NOW,
        T,
      ).status,
    ).toBe("red");
    expect(rateBackups(backups(), NOW, T)).toEqual({
      status: "yellow",
      label: "No completed backup yet",
    });
    expect(rateBackups(backups({ phase: "running", at: NOW }), NOW, T).status).toBe("yellow");
  });
});

describe("audit_chain", () => {
  const started = ago(H);
  it("reuses the anchor's verification", () => {
    expect(rateAuditChain(undefined, NOW, T).status).toBe("unknown");
    expect(rateAuditChain({ startedAt: started, verifiedAt: null, broken: false }, NOW, T)).toEqual(
      { status: "green", label: "Intact; first verification pending" },
    );
    expect(
      rateAuditChain({ startedAt: started, verifiedAt: ago(5 * 60_000), broken: false }, NOW, T),
    ).toMatchObject({ status: "green", label: "Intact" });
    expect(
      rateAuditChain({ startedAt: ago(100 * H), verifiedAt: ago(49 * H), broken: false }, NOW, T)
        .status,
    ).toBe("yellow");
    expect(
      rateAuditChain({ startedAt: started, verifiedAt: ago(60_000), broken: true }, NOW, T).status,
    ).toBe("red");
  });
});

describe("pg_replication / backup_age sources (KOBE-948)", () => {
  it("are not configured without CNPG reads, unknown when set up but not visible", async () => {
    const base = { db: {} as never, now: NOW };
    expect((await pgReplicationCheck.run(base)).status).toBe("not_configured");
    expect((await backupAgeCheck.run(base)).status).toBe("not_configured");
    expect((await pgReplicationCheck.run({ ...base, cnpgExpected: true })).status).toBe("unknown");
    expect((await backupAgeCheck.run({ ...base, cnpgExpected: true })).status).toBe("unknown");
  });
});
