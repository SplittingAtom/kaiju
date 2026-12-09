import type { KaijuDb } from "@kaiju/db";
import { describe, expect, it } from "vitest";
import type { NodeCondition } from "../session-usage/metrics.js";
import {
  runSystemChecks,
  SYSTEM_CHECKS,
  type CheckResult,
  type SystemCheckContext,
} from "./checks.js";
import { rateAuditChain } from "./checks/data/audit-chain.js";
import { rateBackups, rateReplication } from "./checks/data/cnpg.js";
import { rateConnections, rateLongTx, rateMigrations, rateSize } from "./checks/data/postgres.js";
import { rateBreakGlass, rateTls } from "./checks/security/index.js";
import { rateEmbeddings, rateScheduler, rateWorkspaceSync } from "./checks/services/activity.js";
import { rateForwarding } from "./checks/services/audit-forwarding.js";
import { rateMail } from "./checks/services/mail.js";
import { rateProxy } from "./checks/services/proxies.js";
import { rateConnectors, rateSiteBudget } from "./checks/services/site.js";
import type { JobRunRow } from "./job-runs.js";
import { DEFAULT_THRESHOLDS as T } from "./thresholds.js";
import { nodeAllocationCheck, nodeImagesCheck } from "./checks/compute/nodes.js";
import { clusterCtx, node as fakeNode, pod as fakePod } from "../testing/cluster-health.js";

/**
 * KOBE-930 (SH-3 ac-4, spec §6.3/§8): no check output holds a hostname, an IP address, a URL or a
 * raw error. Scans every label and value of (1) SH-3's ratings over their fixtures, (2) SH-1's
 * checks over theirs, and (3) EVERY registered check (SH-2's too, once merged) against hostile
 * sources: every source and the database answer with internal addresses and raw errors, or fail
 * with them. Titles and threshold texts are scanned as well.
 */

const HOST = "pg-primary.kaiju-system.svc.cluster.local";
const IP = "10.42.7.19";
const URL_TEXT = `https://${HOST}:5432/kaiju?sslmode=require`;
const RAW = `connect ECONNREFUSED ${IP}:5432 (${URL_TEXT}) getaddrinfo ENOTFOUND ${HOST}`;

const LEAKS: readonly [string, RegExp][] = [
  ["URL", /\b[a-z][a-z0-9+.-]*:\/\//i],
  ["IPv4", /\b\d{1,3}(?:\.\d{1,3}){3}\b/],
  ["IPv6", /\b[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){2,7}\b/i],
  [
    "hostname",
    /\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+\.[a-z]{2,}\b/i,
  ],
  ["raw error", /\bE[A-Z]{3,}\b|Error\b|\bexception\b|getaddrinfo|\bstack\b|\bat .+:\d+:\d+/],
];

const seen: string[] = [];

/** A Kubernetes node name: a DNS-1123 subdomain (it may look like a hostname or an IPv4). */
const NODE_NAME =
  /^(?=.{1,253}$)[a-z0-9](?:[-a-z0-9]*[a-z0-9])?(?:\.[a-z0-9](?:[-a-z0-9]*[a-z0-9])?)*$/;

/**
 * The text with the cluster's own node names taken out (KOBE-948, decision of 2026-12-08: Site
 * admins may see node names, even IP- or hostname-shaped ones). Only names that are valid node
 * names and are nodes of the fixture are taken out; every other host, IP, URL or error stays.
 */
function withoutNodeNames(text: string, nodeNames: readonly string[]): string {
  let out = text;
  for (const name of nodeNames) {
    if (!NODE_NAME.test(name)) throw new Error(`not a node name: ${name}`);
    // The whole name only: not when it is part of a longer host ("api.<node>.example").
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const whole = new RegExp(`(?<![a-z0-9.-])${escaped}(?![a-z0-9-]|\\.[a-z0-9])`, "gi");
    out = out.replace(whole, "<node>");
  }
  return out;
}

function leaksIn(text: string, nodeNames: readonly string[] = []): string[] {
  const rest = withoutNodeNames(text, nodeNames);
  return LEAKS.filter(([, re]) => re.test(rest)).map(([kind]) => kind);
}

function assertClean(where: string, text: string | undefined, nodeNames: readonly string[] = []) {
  if (text === undefined) return;
  seen.push(text);
  expect(leaksIn(text, nodeNames), `${where}: leak in "${text}"`).toEqual([]);
}

function scan(
  where: string,
  r: Pick<CheckResult, "label" | "value">,
  nodeNames: readonly string[] = [],
): void {
  assertClean(`${where} label`, r.label, nodeNames);
  assertClean(`${where} value`, r.value, nodeNames);
}

const NOW = new Date("2026-12-08T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const H = 3_600_000;

describe("the scan itself", () => {
  it("catches each kind of leak", () => {
    for (const bad of [URL_TEXT, IP, HOST, RAW, "fe80::1:2", "TypeError: x", "ETIMEDOUT"]) {
      expect(
        LEAKS.some(([, re]) => re.test(bad)),
        bad,
      ).toBe(true);
    }
    for (const fine of ["3 of 3 nodes ready", "12.5 %", "2.0 GB, +10 % in 7 days", "120 ms"]) {
      expect(
        LEAKS.some(([, re]) => re.test(fine)),
        fine,
      ).toBe(false);
    }
  });
});

// --- node names (KOBE-948) -----------------------------------------------------------------------

describe("node names in check output (KOBE-948)", () => {
  const HOST_NODE = "worker-3.cluster.example.test";
  const IP_NODE = "192.0.2.17";
  const NODES = [HOST_NODE, IP_NODE];
  const SERVER = "registry.example.test/team/kaiju-server:v1";

  it("the scan allows the cluster's node names, even host- or IP-shaped", () => {
    expect(leaksIn(`Images missing on ${HOST_NODE}, ${IP_NODE}`, NODES)).toEqual([]);
    // Without the allowance the same text trips the scan: the allowance is what lets it through.
    expect(leaksIn(`Images missing on ${HOST_NODE}, ${IP_NODE}`)).toEqual(
      expect.arrayContaining(["IPv4", "hostname"]),
    );
  });

  it("other hosts, IPs, URLs and raw errors stay forbidden beside node names", () => {
    for (const bad of [
      `Images missing on ${HOST_NODE}, db.internal.example.test`,
      `Images missing on ${IP_NODE}, 10.42.7.19`,
      `${HOST_NODE}: ${URL_TEXT}`,
      `${IP_NODE}: connect ECONNREFUSED`,
      // A node name as part of a longer host is not the node name.
      `api.${HOST_NODE}.evil.example`,
    ]) {
      expect(leaksIn(bad, NODES), bad).not.toEqual([]);
    }
    expect(() => withoutNodeNames("x", ["https://not-a-node"])).toThrow();
  });

  it("node_allocation and node_images name such nodes and pass the scan", async () => {
    const nodes = NODES.map((name) => fakeNode(name, { cpu: "1" }));
    const releasePods = NODES.map((name, i) =>
      fakePod(`server-${i}`, { component: "server", node: name, cpu: "990m", image: SERVER }),
    );
    const ctx = clusterCtx({ fake: { nodes, releasePods } });
    const alloc = await nodeAllocationCheck.run(ctx);
    const images = await nodeImagesCheck.run(ctx);
    expect(alloc.status).toBe("red");
    expect(images.status).toBe("yellow");
    for (const r of [alloc, images]) {
      expect(r.label).toContain(HOST_NODE);
      expect(r.label).toContain(IP_NODE);
      scan("node names", r, NODES);
    }
  });
});

describe("SH-3 ratings over their fixtures (ac-4)", () => {
  it("never hold an address or an error", () => {
    const all: [string, Pick<CheckResult, "label" | "value">][] = [];
    const add = (id: string, r: Pick<CheckResult, "label" | "value">) => all.push([id, r]);
    for (const [used, max] of [
      [1, 100],
      [80, 100],
      [95, 100],
      [1, 0],
    ] as const) {
      add("pg_connections", rateConnections({ used, max }, T));
    }
    for (const weekAgo of [null, { day: "d", bytes: 1e9 }, { day: "d", bytes: 1e6 }]) {
      add("pg_size", rateSize({ bytes: 2e9, weekAgo }, T));
    }
    add("pg_long_tx", rateLongTx({ visible: false }, T));
    for (const oldestMs of [null, 1_000, 6 * 60_000, 2 * H]) {
      add("pg_long_tx", rateLongTx({ visible: true, oldestMs }, T));
    }
    add("migrations", rateMigrations({ known: false }));
    for (const applied of [1, 2, 3])
      add("migrations", rateMigrations({ known: true, applied, bundled: 2 }));
    add("pg_replication", rateReplication(undefined));
    for (const reason of ["forbidden", "not_found", "no_metrics_api", "error"] as const) {
      add("pg_replication", rateReplication({ available: false, reason }));
      add("backup_age", rateBackups({ available: false, reason }, NOW, T));
    }
    for (const [i, r] of [
      [3, 3],
      [3, 2],
      [3, 1],
      [1, 0],
    ] as const) {
      add(
        "pg_replication",
        rateReplication({ available: true, value: { instances: i, readyInstances: r } }),
      );
    }
    for (const b of [
      [],
      [{ phase: "failed", at: ago(H) }],
      [{ phase: "completed", at: ago(H) }],
      [{ phase: "completed", at: ago(30 * H) }],
      [
        { phase: "failed", at: ago(H) },
        { phase: "completed", at: ago(80 * H) },
      ],
    ]) {
      add("backup_age", rateBackups({ available: true, value: b }, NOW, T));
    }
    add("backup_age", rateBackups(undefined, NOW, T));
    add("audit_chain", rateAuditChain(undefined, NOW, T));
    for (const v of [
      { startedAt: ago(H), verifiedAt: null, broken: false },
      { startedAt: ago(H), verifiedAt: ago(60_000), broken: false },
      { startedAt: ago(90 * H), verifiedAt: ago(50 * H), broken: false },
      { startedAt: ago(H), verifiedAt: ago(60_000), broken: true },
    ]) {
      add("audit_chain", rateAuditChain(v, NOW, T));
    }
    for (const c of [null, 80, 100]) add("site_budget", rateSiteBudget(c));
    for (const f of [
      { total: 0, failing: 0, previous: null },
      { total: 4, failing: 0, previous: null },
      { total: 4, failing: 1, previous: { status: "yellow" as const, since: ago(2 * H) } },
      { total: 4, failing: 4, previous: { status: "red" as const, since: ago(H) } },
    ]) {
      add("connectors", rateConnectors(f, NOW, T));
    }
    for (const e of [
      { configured: false as const },
      { configured: true as const, calls: 0, failed: 0 },
      { configured: true as const, calls: 9, failed: 3 },
    ]) {
      add("embeddings", rateEmbeddings(e, T));
    }
    for (const m of [
      null,
      { failedLastHour: 0, recent: [] },
      { failedLastHour: 2, recent: [true] },
      { failedLastHour: 9, recent: [true, true, true, true, true] },
    ]) {
      add("mail", rateMail(m, T));
    }
    for (const dests of [
      null,
      [],
      [
        {
          destination: "syslog" as const,
          status: "failing" as const,
          behind: 4,
          lastSuccessAt: null,
        },
      ],
      [
        {
          destination: "otlp" as const,
          status: "ok" as const,
          behind: 4,
          lastSuccessAt: ago(3 * H).toISOString(),
        },
      ],
      [
        {
          destination: "otlp" as const,
          status: "pending" as const,
          behind: null,
          lastSuccessAt: null,
        },
      ],
    ]) {
      add("audit_forwarding", rateForwarding(dests, NOW, T));
    }
    for (const o of [null, ago(60_000), ago(H), ago(5 * H)]) {
      add("scheduler", rateScheduler(o, NOW, T));
      add("workspace_sync", rateWorkspaceSync(o, NOW, T));
    }
    for (const r of [
      undefined,
      { ok: false as const, reason: "invalid" as const },
      { ok: false as const, reason: "unreachable" as const },
      { ok: true as const, validTo: new Date(NOW.getTime() + 5 * 86_400_000) },
    ]) {
      add("tls_expiry", rateTls(r, NOW, T));
    }
    for (const n of [0, 3]) add("break_glass", rateBreakGlass(n));
    for (const [id, r] of all) scan(id, r);
    expect(all.length).toBeGreaterThan(60);
  });

  it("proxy probes that fail with an address answer without it", async () => {
    scan("proxy", await rateProxy(() => Promise.reject(new Error(RAW))));
    scan("proxy", await rateProxy(async () => false));
  });
});

// --- SH-1's checks over fixtures -----------------------------------------------------------------

const rowsDb = (rows: Record<string, unknown>[]) =>
  ({ execute: async () => ({ rows }) }) as unknown as KaijuDb;
const node = (over: Partial<NodeCondition>): NodeCondition => ({
  name: "node-a",
  ready: true,
  diskPressure: false,
  memoryPressure: false,
  pidPressure: false,
  unschedulable: false,
  ...over,
});
const job = (over: Partial<JobRunRow>): JobRunRow => ({
  job: "audit-anchor",
  intervalS: 300,
  lastStartedAt: ago(60_000),
  lastSucceededAt: ago(60_000),
  lastFailedAt: null,
  failuresInRow: 0,
  lastErrorClass: null,
  ...over,
});

describe("SH-1's checks over fixtures (ac-4)", () => {
  it("never hold an address or an error", async () => {
    const contexts: SystemCheckContext[] = [
      { db: rowsDb([]), now: NOW },
      {
        db: rowsDb([{ desired: 2, synced: 1, error: RAW, attempt: ago(H) }]),
        now: NOW,
        metrics: {
          pods: async () => ({ available: true, pods: [] }),
          nodes: async () => ({ available: true, nodes: [] }),
          nodeStatus: async () => ({
            available: true,
            nodes: [
              node({ ready: false }),
              node({ diskPressure: true }),
              node({ unschedulable: true }),
            ],
          }),
        },
        deployments: {
          list: async () => ({
            available: true,
            deployments: [
              { component: "server", desired: 2, available: 0 },
              { component: "web", desired: 2, available: 1 },
            ],
          }),
        },
        providerCalls: async () => ({ calls: 100, errors: 60 }),
        jobRuns: async () => [
          job({ failuresInRow: 3, lastErrorClass: "network" }),
          job({ job: "budgets", lastSucceededAt: ago(H), intervalS: 30 }),
        ],
      },
      {
        db: rowsDb([{ desired: 1, synced: 1, error: null, attempt: null }]),
        now: NOW,
        providerCalls: async () => ({ calls: 100, errors: 0 }),
        jobRuns: async () => [job({})],
      },
    ];
    for (const ctx of contexts) {
      for (const out of await runSystemChecks(ctx, SYSTEM_CHECKS.slice(0, 6))) scan(out.id, out);
    }
  });
});

// --- every registered check against hostile sources --------------------------------------------

/**
 * A stand-in for any source or the database: every property and call gives itself back, and
 * awaiting it gives `value` (an array that also has `rows`, so both drizzle shapes are covered), or
 * the raw error when `fail` is set. Records whose fields are the hostile text.
 */
function hostile(fail: boolean): unknown {
  const row = new Proxy({}, { get: (_t, p) => (p === "then" ? undefined : RAW) });
  const value = Object.assign([row], { rows: [row], rowCount: 1 });
  const target = function () {};
  const self: unknown = new Proxy(target, {
    get(_t, p) {
      if (p === "then") {
        return (resolve: (v: unknown) => void, reject: (e: unknown) => void) =>
          fail ? reject(new Error(RAW)) : resolve(value);
      }
      if (p === Symbol.iterator) return fail ? undefined : () => [RAW][Symbol.iterator]();
      if (p === Symbol.toPrimitive) return () => RAW;
      return self;
    },
    apply() {
      if (fail) throw new Error(RAW);
      return self;
    },
  });
  return self;
}

function hostileContext(fail: boolean): SystemCheckContext {
  const source = hostile(fail);
  const base = { db: source, now: NOW, thresholds: T } as Record<PropertyKey, unknown>;
  return new Proxy(base, {
    get: (t, p) => (p in t ? t[p] : source),
    has: () => true,
  }) as unknown as SystemCheckContext;
}

describe("every registered check against hostile sources (ac-4)", () => {
  it.each([
    ["answering with internal addresses", false],
    ["failing with raw errors", true],
  ])("never repeats them when %s", async (_what, fail) => {
    const out = await runSystemChecks(hostileContext(fail), SYSTEM_CHECKS, () => undefined, 1_000);
    expect(out).toHaveLength(SYSTEM_CHECKS.length);
    for (const r of out) scan(r.id, r);
  });

  it("titles and threshold texts hold none either", () => {
    for (const c of SYSTEM_CHECKS) {
      assertClean(`${c.id} title`, c.title);
      assertClean(`${c.id} threshold`, c.threshold(T) ?? undefined);
    }
    expect(seen.length).toBeGreaterThan(SYSTEM_CHECKS.length);
  });
});
