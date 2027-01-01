import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { KaijuDatabase, KaijuDb } from "@kaiju/db";
import { metrics } from "@kaiju/telemetry";
import { describe, expect, it, vi } from "vitest";
import { BackgroundTasks } from "../background.js";
import { startUsageSnapshots } from "../skills/usage-snapshot.js";
import { recordTeamReconcile } from "./record.js";

/** kaiju_background_failures_total (KOBE-1107): every background job's failed pass. */
const failures = (task: string) => metrics.value("kaiju_background_failures_total", { task });

const down = () => Promise.reject(new Error("database down"));

describe("background failures (KOBE-1107)", () => {
  it("a failed off-request task counts under task=background; a task that succeeds does not", async () => {
    const tasks = new BackgroundTasks();
    const before = await failures("background");
    tasks.run("t ok", () => Promise.resolve());
    tasks.run("t failed", down);
    await tasks.idle();
    expect(await failures("background")).toBe(before + 1);
  });

  it("a job loop that catches its own error still counts the failed pass by job name", async () => {
    const before = await failures("skill-usage-snapshot");
    const log = { error: vi.fn() };
    const stop = startUsageSnapshots({
      db: { execute: down } as unknown as KaijuDb,
      pool: {} as KaijuDatabase["pool"],
      log,
    });
    await stop();
    expect(log.error).toHaveBeenCalledWith(expect.anything(), "skill usage snapshot failed");
    expect(await failures("skill-usage-snapshot")).toBe(before + 1);
  });

  it("a team reconcile pass with a failed namespace counts once; a clean one does not", async () => {
    const before = await failures("team-reconcile");
    recordTeamReconcile({ failed: 0, durationMs: 5 });
    recordTeamReconcile({ failed: 3, durationMs: 5 });
    expect(await failures("team-reconcile")).toBe(before + 1);
  });

  it("every scheduled job's loop counts its failures under its job name", () => {
    // Loops that catch and log their own errors (timeJob counts the rest, e.g. every()).
    const sites: readonly (readonly [string, string])[] = [
      ["audit/anchor.ts", "audit-anchor"],
      ["audit/forward/forwarder.ts", "audit-forwarding"],
      ["break-glass/sweeper.ts", "break-glass"],
      ["approvals/service.ts", "approvals"],
      ["budgets/monitor.ts", "budgets"],
      ["egress/request-notify.ts", "egress-requests"],
      ["notifications/email.ts", "notification-emails"],
      ["egress/blocked-relay.ts", "egress-blocked"],
      ["offboarding/index.ts", "offboarding"],
      ["connectors/refresh.ts", "connector-refresh"],
      ["connectors/protocol-recheck.ts", "connector-protocol-recheck"],
      ["git/health-job.ts", "git-health"],
      ["git/conversion/job.ts", "git-conversion-resume"],
      ["git/mirror/job.ts", "git-mirror"],
      ["models/sync.ts", "model-gateway-sync"],
      ["skills/default-sync.ts", "skill-default-sync"],
      ["connectors/skill-sync/run.ts", "connector-skill-sync"],
      ["skills/usage-snapshot.ts", "skill-usage-snapshot"],
      ["skills/hash-checks.ts", "skill-hash-recompute"],
      ["skills/rescan.ts", "skill-rescan"],
      ["skills/mirror/runner.ts", "skill-mirror-sweep"],
      ["skills/repos/checker.ts", "skill-repo-check"],
      ["mcp/tasks/poller.ts", "connector-tasks"],
      ["sandbox-lifecycle/lifecycle.ts", "hibernation"],
      ["sandbox/runtime.ts", "pod-reconciler"],
      ["sandbox/runtime.ts", "team-reconcile"],
      ["workspace-sync/service.ts", "workspace-collector"],
      ["system-health/runner.ts", "system-health"],
      ["sandbox-wire/wire.ts", "sandbox-wire-sweep"],
      ["sandbox-wire/wire.ts", "run-ended"],
      ["startup/jobs.ts", "elicitations"],
      ["startup/jobs.ts", "agent-questions"],
      ["startup/jobs.ts", "skills-setup-mode-expiry"],
      ["startup/jobs.ts", "egress-header-reseal"],
    ];
    const missing = sites.filter(([file, task]) => {
      const src = readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), "utf8");
      return !src.includes(`countBackgroundFailure("${task}")`);
    });
    expect(missing).toEqual([]);
    const doc = readFileSync(
      fileURLToPath(new URL("../../../../docs/metrics.md", import.meta.url)),
      "utf8",
    );
    expect(sites.filter(([, task]) => !doc.includes(`\`${task}\``))).toEqual([]);
  });
});
