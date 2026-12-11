import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { KaijuDb } from "@kaiju/db";
import { HealthMemory } from "./checks/compute/sources.js";
import { fakeReader, node, pod } from "../testing/cluster-health.js";
import { openHarness, type Harness } from "../testing/harness.js";
import {
  cardStatuses,
  runSystemChecks,
  SYSTEM_CHECKS,
  worstStatus,
  type SystemCheckContext,
} from "./checks.js";

/**
 * KOBE-948 ac-3: a fresh install with no optional feature set up (no Prometheus, Longhorn check,
 * object storage, CloudNativePG reads, SMTP, HTTPS public address, audit forwarding, embedding
 * model; SSO checks still stubbed) is green overall and on every card. Every check runs against a
 * fresh database; the cluster is a healthy fake (one ready node holding the images, the server
 * pod running, the isolation runtime verified).
 */

let h: Harness;
let db: KaijuDb;
beforeAll(async () => {
  h = await openHarness();
  db = h.deps.database.db;
  // The chart grants this on its bundled Postgres (D4); the docs ask it of an external one.
  const role = decodeURIComponent(new URL(h.appUrl).username);
  await h.admin.query(`GRANT pg_read_all_stats TO "${role}"`);
  // A running install's model gateway has applied the seeded provider settings at its start.
  await h.admin.query(
    `UPDATE model_gateway_state SET synced_version = desired_version, last_attempt_at = now()`,
  );
});
afterAll(async () => {
  await h?.close();
});

const SERVER = "registry.example.test/team/kaiju-server:v1";
const SANDBOX = "registry.example.test/team/kaiju-sandbox:v1";

/** Checks that answer not_configured on such an install, each for a feature that is not set up. */
const NOT_SET_UP = [
  "node_disk",
  "workspace_volumes",
  "longhorn",
  "object_store",
  "metrics_scrape",
  "clock_skew",
  "pg_replication",
  "pg_disk",
  "backup_age",
  "embeddings",
  "mail",
  "audit_forwarding",
  "tls_expiry",
  "sso",
].sort();

function freshSite(now: Date): SystemCheckContext {
  return {
    db,
    now,
    metrics: {
      pods: async () => ({ available: true, pods: [] }),
      nodes: async () => ({ available: true, nodes: [] }),
      nodeStatus: async () => ({
        available: true,
        nodes: [
          {
            name: "node-a",
            ready: true,
            diskPressure: false,
            memoryPressure: false,
            pidPressure: false,
            unschedulable: false,
          },
        ],
      }),
    },
    deployments: {
      list: async () => ({
        available: true,
        deployments: [{ component: "server", desired: 1, available: 1 }],
      }),
    },
    cluster: {
      memory: new HealthMemory(),
      kube: fakeReader({
        nodes: [node("node-a", { images: [[SERVER], [SANDBOX]] })],
        releasePods: [pod("server-1", { component: "server", node: "node-a", image: SERVER })],
      }),
      isolation: () => ({
        state: "verified",
        runtimeClassName: "gvisor",
        handler: "runsc",
        checkedAt: now,
      }),
      sandboxImage: SANDBOX,
      releaseNamespace: "kaiju",
    },
    providerCalls: async () => ({ calls: 0, errors: 0 }),
    jobRuns: async () => [
      {
        job: "audit-anchor",
        intervalS: 300,
        lastStartedAt: now,
        lastSucceededAt: now,
        lastFailedAt: null,
        failuresInRow: 0,
        lastErrorClass: null,
      },
    ],
    auditAnchor: () => ({ startedAt: now, verifiedAt: now, broken: false }),
    auditForwarding: [],
    mailConfigured: false,
    proxies: { egress_proxy: async () => true, mcp_proxy: async () => true },
  };
}

describe("a fresh install with no optional features (KOBE-948 ac-3)", () => {
  it("is green overall and per card; the features not set up are listed as not configured", async () => {
    const errors: string[] = [];
    const out = await runSystemChecks(freshSite(new Date()), SYSTEM_CHECKS, (id) =>
      errors.push(id),
    );
    expect(errors).toEqual([]);
    expect(out).toHaveLength(SYSTEM_CHECKS.length);
    const notConfigured = out.filter((r) => r.status === "not_configured");
    expect(notConfigured.map((r) => r.id).sort()).toEqual(NOT_SET_UP);
    for (const r of notConfigured) expect(r.label.length).toBeGreaterThan(0);
    const counted = out.filter((r) => r.status !== "not_configured");
    expect(
      counted.filter((r) => r.status !== "green").map((r) => `${r.id}: ${r.status} ${r.label}`),
    ).toEqual([]);
    expect(worstStatus(out)).toBe("green");
    expect(Object.values(cardStatuses(out))).toEqual(["green", "green", "green", "green", "green"]);
  });
});
