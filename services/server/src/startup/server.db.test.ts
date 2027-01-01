import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { signingKeyEnvName } from "@kaiju/session-token";
import { createTestDatabase, testServerUrl, type TestDatabase } from "@kaiju/db/testing";
import { waitFor } from "@kaiju/protocol/testing";
import { loadConfig, type Config } from "../config.js";
import type { RuntimeClassLike } from "../isolation/runtime-class.js";
import { SchedulerRunner } from "../scheduler/runner.js";
import { waitForAppSessionsToClose } from "../testing/app-sessions.js";
import { FakeS3 } from "../testing/fake-s3.js";
import { KEY_PAIRS, SETTINGS } from "../testing/sandbox-fixtures.js";
import { startServer } from "./server.js";

/**
 * KOBE-709 (review CODE-8): `startServer(config)` builds the whole process and `stop()` takes it
 * all down again: every job's timer, the listeners, the LISTEN client and the pools.
 */
let database: TestDatabase;
const silent = pino({ level: "silent" });
const s3 = new FakeS3("kaiju-test", "AKIDSTARTSERVER");
let s3Url = "";
// The sandbox runtime's Kubernetes client reads KUBECONFIG: a cluster nobody listens on, so every
// call fails at once (the runtime logs it) and nothing reaches a real cluster.
const kubeDir = mkdtempSync(join(tmpdir(), "kaiju-start-server-"));
const previousKubeconfig = process.env.KUBECONFIG;

/**
 * A port held open for the whole file (KOBE-939). The sandbox and internal listeners' configured
 * ports point at it, so a listener that bound its configured port would fail with EADDRINUSE:
 * the tests make them take port 0 instead, and no port is picked, released, then bound later
 * (which a parallel test file could take in between).
 */
const busy = createServer();
let busyPort = 0;

beforeAll(async () => {
  database = await createTestDatabase(testServerUrl());
  s3Url = await s3.start();
  const kubeconfig = join(kubeDir, "config");
  writeFileSync(
    kubeconfig,
    [
      "apiVersion: v1",
      "kind: Config",
      "clusters: [{ name: none, cluster: { server: 'https://127.0.0.1:1' } }]",
      "users: [{ name: none, user: { token: none } }]",
      "contexts: [{ name: none, context: { cluster: none, user: none, namespace: kaiju } }]",
      "current-context: none",
    ].join("\n"),
  );
  process.env.KUBECONFIG = kubeconfig;
  await new Promise<void>((resolve) => busy.listen(0, resolve));
  const address = busy.address();
  if (typeof address !== "object" || !address) throw new Error("no port");
  busyPort = address.port;
});
afterAll(async () => {
  await new Promise<void>((resolve) => busy.close(() => resolve()));
  if (previousKubeconfig === undefined) delete process.env.KUBECONFIG;
  else process.env.KUBECONFIG = previousKubeconfig;
  rmSync(kubeDir, { recursive: true, force: true });
  await s3.stop();
  await database.drop();
});

/** A sandbox configuration (fake cluster), object storage (FakeS3) and the MCP proxy key. */
function sandboxEnv(): Record<string, string> {
  const settings = {
    ...SETTINGS,
    endpoints: {
      ...SETTINGS.endpoints,
      server: { ...SETTINGS.endpoints.server, targetPort: busyPort },
    },
  };
  const keys = Object.fromEntries(
    Object.entries(KEY_PAIRS).map(([audience, pair]) => [
      signingKeyEnvName(audience as keyof typeof KEY_PAIRS),
      pair.privatePem,
    ]),
  );
  return {
    KAIJU_SANDBOX_CONFIG: JSON.stringify(settings),
    ...keys,
    KAIJU_RUNTIME_CLASS: "gvisor",
    KAIJU_S3_BUCKET: s3.bucket,
    KAIJU_S3_ENDPOINT: s3Url,
    KAIJU_S3_ACCESS_KEY_ID: s3.accessKeyId,
    KAIJU_S3_SECRET_ACCESS_KEY: "secret-for-start-server",
    KAIJU_INTERNAL_PORT: String(busyPort),
    KAIJU_MCP_PROXY_INTERNAL_KEY: "k".repeat(32),
  };
}

const GVISOR: RuntimeClassLike[] = [{ metadata: { name: "gvisor" }, handler: "runsc" }];

/** Timers created while a test runs that were neither cleared nor (for a timeout) fired. */
class TimerLedger {
  readonly #live = new Map<unknown, string>();
  readonly #originals = {
    setTimeout: globalThis.setTimeout,
    setInterval: globalThis.setInterval,
    clearTimeout: globalThis.clearTimeout,
    clearInterval: globalThis.clearInterval,
  };

  install(): void {
    this.#live.clear();
    const { setTimeout, setInterval, clearTimeout, clearInterval } = this.#originals;
    const live = this.#live;
    const where = () => new Error().stack?.split("\n").slice(3, 6).join(" | ") ?? "";
    globalThis.setTimeout = ((fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const handle: unknown = setTimeout(
        (...a: unknown[]) => {
          live.delete(handle);
          fn(...a);
        },
        ms,
        ...args,
      );
      live.set(handle, `timeout ${String(ms)} ms at ${where()}`);
      return handle;
    }) as typeof globalThis.setTimeout;
    globalThis.setInterval = ((fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const handle = setInterval(fn, ms, ...args);
      live.set(handle, `interval ${String(ms)} ms at ${where()}`);
      return handle;
    }) as typeof globalThis.setInterval;
    globalThis.clearTimeout = ((h: Parameters<typeof clearTimeout>[0]) => {
      live.delete(h);
      clearTimeout(h);
    }) as typeof globalThis.clearTimeout;
    globalThis.clearInterval = ((h: Parameters<typeof clearInterval>[0]) => {
      live.delete(h);
      clearInterval(h);
    }) as typeof globalThis.clearInterval;
  }

  uninstall(): void {
    Object.assign(globalThis, this.#originals);
  }

  live(): string[] {
    return [...this.#live.values()];
  }
}

/**
 * No live timer once the stop's last callbacks ran (a query the LISTEN client still had on the
 * wire errors on the next ticks). Well under every job's interval and the 10 s query timeouts,
 * so a leaked timer cannot clear itself by firing.
 */
const settledTimers = () =>
  expect.poll(() => timers.live(), { timeout: 2_000, interval: 50 }).toEqual([]);

const sockets = () =>
  process.getActiveResourcesInfo().filter((r) => r === "TCPServerWrap" || r === "TCPSocketWrap")
    .length;

function serverConfig(extra: Record<string, string> = {}): Config {
  const config = loadConfig({
    ...extra,
    KAIJU_DATABASE_URL: database.appUrl,
    KAIJU_PUBLIC_URL: "http://localhost:3000",
    KAIJU_AUTH_SECRET: "s".repeat(48),
    KAIJU_SETUP_TOKEN: "setup-token-for-start-server-0",
    KAIJU_SMTP_HOST: "127.0.0.1",
    KAIJU_SMTP_FROM: "Kaiju <kaiju@example.com>",
  });
  // Any free port, for the internal listener too (never a picked-then-released one, KOBE-939).
  return { ...config, port: 0, internalPort: 0 };
}

const timers = new TimerLedger();
beforeEach(() => timers.install());
afterEach(() => timers.uninstall());

describe("startServer (KOBE-709)", () => {
  it("serves, and stop() leaves no live timers, sockets or database sessions", async () => {
    const before = sockets();
    const server = await startServer(serverConfig(), { env: {}, log: silent });
    expect(server.port).toBeGreaterThan(0);
    const res = await new Promise<number>((resolve, reject) => {
      // No keep-alive agent: the test's own client must not hold a socket open.
      import("node:http")
        .then(({ get }) =>
          get({ host: "127.0.0.1", port: server.port, path: "/healthz", agent: false }, (r) => {
            r.resume();
            r.on("end", () => resolve(r.statusCode ?? 0));
          }).on("error", reject),
        )
        .catch(reject);
    });
    expect(res).toBe(200);
    expect(timers.live().length).toBeGreaterThan(0);

    // Memoised: a second signal waits for the same shutdown instead of closing twice.
    const first = server.stop();
    expect(server.stop()).toBe(first);
    await first;

    await settledTimers();
    await expect.poll(sockets).toBeLessThanOrEqual(before);
    await waitForAppSessionsToClose(database.appRole);
  });

  it("starts every job with a sandbox runtime and object storage, and stops them all", async () => {
    const before = sockets();
    const env = sandboxEnv();
    const server = await startServer(serverConfig(env), {
      env,
      log: silent,
      listRuntimeClasses: () => Promise.resolve(GVISOR),
      sandboxListenPort: 0,
    });
    expect(server.jobs).toEqual(
      expect.arrayContaining([
        "isolation",
        "kaiju-skills-seed",
        "workspace-collector",
        "external-scan-sweep",
        "skill-late-scan",
        "skill-mirror-sweep",
        "skill-repo-check",
        "skill-eval-hub",
        "skill-eval-sweep",
        "skill-eval-reaper",
        "retention",
        "offboarding",
        "team-reconciler",
        "hibernation",
        "pod-reconciler",
        "scheduled-run-hook",
        "skill-draft-turns",
        "run-metrics",
        "orbit-eval-sweep",
      ]),
    );
    await server.stop();
    await settledTimers();
    await expect.poll(sockets).toBeLessThanOrEqual(before);
    await waitForAppSessionsToClose(database.appRole);
  });

  it("stops every job on its own with a small query pool (KOBE-908)", async () => {
    // Each advisory-lock job holds a pooled connection for its lock and queries on another: with
    // every connection held for a lock, no pass could finish until the 10 s acquire timeouts, so
    // stop() cut the jobs off and closed the pool under their pending connects.
    const lateStops: unknown[] = [];
    const log = pino(
      { level: "warn" },
      {
        write: (line: string) => {
          const entry = JSON.parse(line) as { msg?: string; job?: string };
          if (entry.msg === "server job did not stop in time") lateStops.push(entry.job);
        },
      },
    );
    const env = { ...sandboxEnv(), KAIJU_DB_POOL_MAX: "2" };
    const server = await startServer(serverConfig(env), {
      env,
      log,
      listRuntimeClasses: () => Promise.resolve(GVISOR),
      sandboxListenPort: 0,
    });
    await server.stop();
    expect(lateStops).toEqual([]);
    await settledTimers();
    await waitForAppSessionsToClose(database.appRole);
  });

  it("starts the scheduler's runner only once the isolation check has settled", async () => {
    const tick = vi.spyOn(SchedulerRunner.prototype, "tick");
    let answer: (classes: RuntimeClassLike[]) => void = () => undefined;
    const listed = new Promise<RuntimeClassLike[]>((resolve) => {
      answer = resolve;
    });
    let asked = 0;
    const env = sandboxEnv();
    const server = await startServer(
      { ...serverConfig(env), process: "scheduler" },
      {
        env,
        log: silent,
        listRuntimeClasses: () => {
          asked += 1;
          return listed;
        },
        sandboxListenPort: 0,
      },
    );
    try {
      expect(server.jobs).toContain("scheduler");
      // The isolation check is waiting on its answer: the runner must not have started.
      await waitFor(() => asked > 0, "the isolation check to ask for the RuntimeClasses");
      expect(tick).not.toHaveBeenCalled();
      answer(GVISOR);
      await expect.poll(() => tick.mock.calls.length).toBeGreaterThan(0);
    } finally {
      await server.stop();
      tick.mockRestore();
    }
    await settledTimers();
    await waitForAppSessionsToClose(database.appRole);
  });

  it("serves /metrics on its own port when KAIJU_METRICS_PORT is set (KOBE-854)", async () => {
    const server = await startServer(
      { ...serverConfig(), process: "scheduler" },
      { env: { KAIJU_METRICS_PORT: "0", KAIJU_BUILD_SHA: "0123abcd" }, log: silent },
    );
    try {
      expect(server.metricsPort).toBeGreaterThan(0);
      expect(server.metricsPort).not.toBe(server.port);
      const res = await fetch(`http://127.0.0.1:${server.metricsPort}/metrics`);
      const text = await res.text();
      expect(text).toMatch(
        /kaiju_build_info\{component="kaiju-scheduler",[^}]*build_sha="0123abcd"/,
      );
      expect(text).toContain('kaiju_db_pool_connections{pool="main",state="idle"}');
      // The user-facing port serves no metrics.
      expect((await fetch(`http://127.0.0.1:${server.port}/metrics`)).status).toBe(404);
    } finally {
      await server.stop();
    }
    await settledTimers();
    await waitForAppSessionsToClose(database.appRole);
  });

  it("starts the scheduler process and stops it the same way", async () => {
    const before = sockets();
    const server = await startServer(
      { ...serverConfig(), process: "scheduler" },
      { env: {}, log: silent },
    );
    await server.stop();
    await settledTimers();
    await expect.poll(sockets).toBeLessThanOrEqual(before);
    await waitForAppSessionsToClose(database.appRole);
  });
});
