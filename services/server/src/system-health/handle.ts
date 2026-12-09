import type { KaijuDb } from "@kaiju/db";
import { readHealthDetails, type HealthDetails } from "./details.js";
import type { HealthSources, RefreshScope, RunnerTick, SystemHealthRunner } from "./runner.js";
import { expireTestOverride, thresholdsInForce } from "./test-override.js";
import { DEFAULT_THRESHOLDS, type SystemHealthThresholds } from "./thresholds.js";

/**
 * What the System health routes need from this process's runner (KOBE-931): the thresholds in
 * force (Helm's, with the test-only override while it lasts), a forced pass (Refresh, the test
 * override) and the Details tables from the runner's sources. Built before the routes and the
 * jobs; the system-health job attaches its runner and sources once it has built them
 * (`startup/process-jobs.ts`). Without one (a process with no runner, the tests), Refresh runs
 * nothing and the Details tables say Kaiju cannot see the cluster.
 */
export class SystemHealthHandle {
  private runner: Pick<SystemHealthRunner, "refresh"> | undefined;
  private sources: HealthSources = {};

  constructor(
    readonly options: {
      readonly db: KaijuDb;
      readonly thresholds?: SystemHealthThresholds;
      /** Chart `systemHealth.testOverrides.enabled` (test installs only). */
      readonly testOverrides?: boolean;
    },
  ) {}

  get helmThresholds(): SystemHealthThresholds {
    return this.options.thresholds ?? DEFAULT_THRESHOLDS;
  }

  get testOverrides(): boolean {
    return this.options.testOverrides === true;
  }

  attach(runner: Pick<SystemHealthRunner, "refresh">, sources: HealthSources): void {
    this.runner = runner;
    this.sources = sources;
  }

  thresholds(now: Date = new Date()): Promise<SystemHealthThresholds> {
    return thresholdsInForce(this.options.db, this.helmThresholds, this.testOverrides, now);
  }

  /**
   * The runner's hook at the start of each pass (KOBE-951): an expired test override is removed
   * and audited, and the checks it named re-run in that pass. Nothing without the override routes.
   */
  expireTestOverride(now: Date = new Date()): Promise<string[]> {
    return this.testOverrides
      ? expireTestOverride(this.options.db, now)
      : Promise.resolve([]);
  }

  refresh(scope?: RefreshScope): Promise<RunnerTick> {
    return this.runner ? this.runner.refresh(scope) : Promise.resolve({ ran: false });
  }

  details(): Promise<HealthDetails> {
    return readHealthDetails(this.sources);
  }
}
