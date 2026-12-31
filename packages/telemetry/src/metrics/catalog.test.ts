import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  countBackgroundFailure,
  countShutdownDrainTimeout,
  kaijuMetrics,
  metrics,
  observePool,
  secondsSince,
  timeJob,
} from "./catalog.js";
import { loadMetricsConfig } from "./config.js";
import { startMetrics } from "./start.js";

const DOC = fileURLToPath(new URL("../../../../docs/metrics.md", import.meta.url));
const DASHBOARD = fileURLToPath(
  new URL("../../../../charts/kaiju/dashboards/kaiju-overview.json", import.meta.url),
);

describe("the metric catalog (KOBE-854)", () => {
  it("documents every metric in docs/metrics.md", () => {
    const doc = readFileSync(DOC, "utf8");
    const missing = metrics
      .definitions()
      .map((d) => d.name)
      .filter((name) => !doc.includes(`\`${name}\``));
    expect(missing).toEqual([]);
  });

  it("the starter dashboard queries only defined metrics, workspace deletion included (KOBE-797)", () => {
    const dashboard = readFileSync(DASHBOARD, "utf8");
    const defined = new Set(metrics.definitions().map((d) => d.name));
    const queried = new Set(
      [...dashboard.matchAll(/\b(kaiju_[a-z0-9_]+?)(?:_bucket|_sum|_count)?\{/g)].map((m) => m[1]),
    );
    expect([...queried].filter((name) => !defined.has(name ?? ""))).toEqual([]);
    for (const name of [
      "kaiju_workspace_deletions",
      "kaiju_workspace_deletion_halted",
      "kaiju_workspace_deletion_namespaces_stuck",
      "kaiju_workspace_deletion_rows_total",
      // KOBE-1082, KOBE-1085
      "kaiju_web_vital_seconds",
      "kaiju_web_vital_cls_ratio",
      "kaiju_send_step_duration_seconds",
    ]) {
      expect(queried.has(name), name).toBe(true);
    }
  });

  it("puts the team label only on run and token counters", () => {
    expect(
      metrics
        .definitions()
        .filter((d) => d.team)
        .map((d) => d.name),
    ).toEqual([
      "kaiju_runs_started_total",
      "kaiju_runs_finished_total",
      "kaiju_model_tokens_total",
    ]);
  });
});

describe("helpers", () => {
  it("resolves sandbox wakes around the 20 s cold-start budget (KOBE-1049)", async () => {
    kaijuMetrics.sandboxWakeDuration.observe({}, 13.2);
    const text = await metrics.text();
    const les = [
      ...text.matchAll(/kaiju_sandbox_wake_duration_seconds_bucket\{le="([^"]+)"\}/g),
    ].map((m) => m[1]);
    // The default buckets jump from 10 s to 30 s, so every wake on the test install fell into one
    // bucket and the p95 against the 20 s budget was an interpolation.
    for (const le of ["12.5", "15", "20", "25"]) expect(les).toContain(le);
  });

  it("resolves gateway overhead around 1 ms and first bytes around a second (KOBE-1084)", async () => {
    kaijuMetrics.modelGatewayOverhead.observe({ route: "/v1/chat/completions" }, 0.001);
    kaijuMetrics.modelFirstByte.observe({ provider: "p", model: "p/m", kind: "stream" }, 1.2);
    const text = await metrics.text();
    const les = (name: string) =>
      [...text.matchAll(new RegExp(`${name}_bucket\\{[^}]*le="([^"]+)"`, "g"))].map((m) => m[1]);
    for (const le of ["0.0005", "0.001", "0.0025", "0.005"]) {
      expect(les("kaiju_model_gateway_overhead_seconds")).toContain(le);
    }
    for (const le of ["0.75", "1", "1.5", "2"]) {
      expect(les("kaiju_model_first_byte_seconds")).toContain(le);
    }
  });

  it("timeJob counts a pass by outcome and records its duration", async () => {
    await timeJob("t-job", () => Promise.resolve(1));
    await expect(timeJob("t-job", () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(await metrics.value("kaiju_job_runs_total", { task: "t-job", outcome: "ok" })).toBe(1);
    expect(await metrics.value("kaiju_job_runs_total", { task: "t-job", outcome: "failed" })).toBe(
      1,
    );
    expect(await metrics.value("kaiju_job_duration_seconds", { task: "t-job" })).toBe(2);
  });

  it("a failed job pass counts one background failure for its task, an ok pass none (KOBE-1107)", async () => {
    await timeJob("t-bg", () => Promise.resolve(1));
    expect(await metrics.value("kaiju_background_failures_total", { task: "t-bg" })).toBe(0);
    await expect(timeJob("t-bg", () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(await metrics.value("kaiju_background_failures_total", { task: "t-bg" })).toBe(1);
  });

  it("countBackgroundFailure counts a pass that caught its own error (KOBE-1107)", async () => {
    countBackgroundFailure("t-caught");
    countBackgroundFailure("t-caught");
    expect(await metrics.value("kaiju_background_failures_total", { task: "t-caught" })).toBe(2);
  });

  it("countShutdownDrainTimeout counts a shutdown that stopped waiting (KOBE-1176)", async () => {
    countShutdownDrainTimeout("t-drain");
    expect(await metrics.value("kaiju_shutdown_drain_timeouts_total", { task: "t-drain" })).toBe(1);
  });

  it("sandbox-wire refusals are counted by reason (KOBE-1107)", async () => {
    kaijuMetrics.sandboxWireRefusals.inc({ reason: "t-reason" });
    expect(await metrics.value("kaiju_sandbox_wire_refusals_total", { reason: "t-reason" })).toBe(
      1,
    );
  });

  it("observePool reports in-use, idle and waiting connections at scrape time", async () => {
    const pool = { totalCount: 5, idleCount: 2, waitingCount: 1 };
    observePool("t-main", pool);
    expect(
      await metrics.value("kaiju_db_pool_connections", { pool: "t-main", state: "in_use" }),
    ).toBe(3);
    expect(
      await metrics.value("kaiju_db_pool_connections", { pool: "t-main", state: "idle" }),
    ).toBe(2);
    expect(await metrics.value("kaiju_db_pool_waiting_clients", { pool: "t-main" })).toBe(1);
  });

  it("secondsSince never goes negative", () => {
    expect(secondsSince(new Date(1_000), 3_000)).toBe(2);
    expect(secondsSince(5_000, 3_000)).toBe(0);
  });

  it("startMetrics sets the build info gauge and serves it", async () => {
    const config = loadMetricsConfig(
      { KAIJU_METRICS_PORT: "9464", KAIJU_BUILD_SHA: "abc123", KAIJU_BUILD_VERSION: "1.2.3" },
      "server",
    );
    const running = await startMetrics({ ...config, port: 0 });
    expect(loadMetricsConfig({ KAIJU_METRICS_PORT: "0" }, "server").port).toBe(0);
    expect(kaijuMetrics.buildInfo).toBeDefined();
    try {
      const text = await (await fetch(`http://127.0.0.1:${running.port}/metrics`)).text();
      expect(text).toContain(
        'kaiju_build_info{component="kaiju-server",version="1.2.3",build_sha="abc123",build_date="unknown",build_number="none"} 1',
      );
    } finally {
      await running.close();
    }
  });
});
