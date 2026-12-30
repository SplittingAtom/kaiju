import type { KaijuDb } from "@kaiju/db";
import { metrics } from "@kaiju/telemetry";
import type { Logger } from "pino";
import { describe, expect, it, vi } from "vitest";
import type { NotebookFiles } from "../../notebooks/files.js";
import type { SandboxRouter } from "../../sandbox-wire/types.js";
import { RunCore } from "./core.js";
import type { RunWorkspace } from "./workspace.js";

/** KOBE-1176: shutdown drains the orchestrator's background tasks, within a time limit. */
const timeouts = () =>
  metrics.value("kaiju_shutdown_drain_timeouts_total", { task: "run-orchestrator" });

function core(log: Partial<Logger> = {}): RunCore {
  return new RunCore({
    db: {} as KaijuDb,
    router: {} as SandboxRouter,
    isolation: () => "available",
    notebooks: {} as NotebookFiles,
    workspace: {} as RunWorkspace,
    log: { warn: vi.fn(), error: vi.fn(), ...log } as unknown as Logger,
  });
}

describe("run orchestrator shutdown (KOBE-1176)", () => {
  it("waits for a task in flight, including one it starts while waiting", async () => {
    const c = core();
    let release = (): void => undefined;
    const done: string[] = [];
    c.track(
      new Promise<void>((resolve) => {
        release = resolve;
      }).then(() => {
        done.push("first");
        c.track(Promise.resolve().then(() => done.push("second")));
      }),
    );
    let shut = false;
    const shutdown = c.shutdown(5_000).then(() => {
      shut = true;
    });
    await Promise.resolve();
    expect(shut).toBe(false);
    expect(c.closed).toBe(true);
    release();
    await shutdown;
    expect(done).toEqual(["first", "second"]);
  });

  it("stops waiting after the time limit, logs and counts it", async () => {
    const warn = vi.fn();
    const c = core({ warn });
    const before = await timeouts();
    c.track(new Promise(() => undefined));
    const started = Date.now();
    await c.shutdown(50);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(warn).toHaveBeenCalledWith(
      { tasks: 1, timeoutMs: 50 },
      "run orchestrator tasks did not finish before shutdown",
    );
    expect(await timeouts()).toBe(before + 1);
  });

  it("an idle orchestrator shuts down at once and counts nothing", async () => {
    const warn = vi.fn();
    const c = core({ warn });
    const before = await timeouts();
    await c.shutdown(10_000);
    expect(warn).not.toHaveBeenCalled();
    expect(await timeouts()).toBe(before);
  });
});
