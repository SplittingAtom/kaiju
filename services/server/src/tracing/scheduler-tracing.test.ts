import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Envelope, type KaijuDb } from "@kaiju/db";
import { createTelemetryController, withSpan, type TelemetryController } from "@kaiju/telemetry";
import type { Logger } from "pino";
import { createInternalTelemetryRoutes } from "../routes/internal-telemetry.js";
import { startProcessTracing, type TracingSync } from "./runtime.js";
import { TRACING_HEADERS_CONTEXT, loadTracingHelm, type StoredTracing } from "./settings.js";

/**
 * KOBE-932: the scheduler holds no envelope key, so it asks the server's internal listener (with
 * its own key) for the tracing configuration in force, like the MCP proxy and the gateway.
 */
const SCHEDULER_KEY = "s".repeat(40);
const envelope = new Envelope("e".repeat(48));
const SECRET = "Basic console-secret";

let collector: Server;
let endpoint: string;
const seen: { headers: IncomingHttpHeaders; body: string }[] = [];
beforeAll(async () => {
  collector = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seen.push({ headers: req.headers, body: Buffer.concat(chunks).toString() });
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((r) => collector.listen(0, "127.0.0.1", r));
  endpoint = `http://127.0.0.1:${(collector.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => collector.close(() => r())));

let sync: TracingSync | undefined;
let controller: TelemetryController | undefined;
afterEach(async () => {
  sync?.stop();
  await controller?.shutdown();
  sync = undefined;
  controller = undefined;
  seen.length = 0;
});

const dbWith = (stored: StoredTracing | undefined) =>
  ({
    execute: () => Promise.resolve({ rows: stored ? [{ value: JSON.stringify(stored) }] : [] }),
  }) as unknown as KaijuDb;

/** The console saved headers for the Helm endpoint: sealed, so only the server can open them. */
const consoleSetting = (): StoredTracing => ({
  enabled: true,
  endpoint,
  captureContent: false,
  headers: {
    source: "site",
    sealed: envelope.seal(JSON.stringify({ authorization: SECRET }), TRACING_HEADERS_CONTEXT),
    names: ["authorization"],
  },
});

function logSink() {
  const lines: unknown[] = [];
  const push = (...args: unknown[]) => lines.push(args);
  const log = { info: push, warn: push, error: push } as unknown as Logger;
  return { log, lines };
}

/** The scheduler's env and a fetch that reaches the server's internal route in-process. */
function schedulerWith(stored: StoredTracing | undefined, env: Record<string, string> = {}) {
  const helmEnv = { KAIJU_OTEL_ENDPOINT: endpoint, ...env };
  const db = dbWith(stored);
  const routes = createInternalTelemetryRoutes({
    db,
    envelope,
    helm: loadTracingHelm(helmEnv, "server"),
    keys: [SCHEDULER_KEY],
  });
  const fetchFn = ((url: string, init?: RequestInit) =>
    routes.request(
      new URL(url).pathname.replace("/internal/v1/telemetry", ""),
      init,
    )) as typeof fetch;
  const schedEnv = {
    ...helmEnv,
    KAIJU_OTEL_CONFIG_URL: "http://kaiju-server:8082",
    KAIJU_OTEL_CONFIG_KEY: SCHEDULER_KEY,
  };
  const helm = loadTracingHelm(schedEnv, "scheduler");
  return { db, helm, schedEnv, fetch: fetchFn };
}

describe("scheduler tracing (KOBE-932)", () => {
  it("exports with the headers sealed in the Site console, read from the server, never logged", async () => {
    const { db, helm, schedEnv, fetch: fetchFn } = schedulerWith(consoleSetting());
    const { log, lines } = logSink();
    controller = createTelemetryController(helm.config);
    sync = startProcessTracing({
      db,
      helm,
      controller,
      envelope: undefined,
      process: "scheduler",
      log,
      env: schedEnv,
      fetch: fetchFn,
      intervalMs: 3_600_000,
    });
    await sync.refresh();
    expect(controller.current()).toMatchObject({
      enabled: true,
      headers: { authorization: SECRET },
      serviceName: "kaiju-scheduler",
    });
    await withSpan("schedule.fire", {}, () => undefined);
    await controller.shutdown();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.headers.authorization).toBe(SECRET);
    expect(seen[0]?.body).toContain("schedule.fire");
    expect(seen[0]?.body).toContain("kaiju-scheduler");
    const logged = JSON.stringify(lines);
    expect(logged).not.toContain("console-secret");
    expect(logged).not.toContain(SCHEDULER_KEY);
  });

  it("follows a switch-off and a Helm lock through the server", async () => {
    const off = { ...consoleSetting(), enabled: false };
    const locked = schedulerWith(off, { KAIJU_OTEL_LOCKED: "true", KAIJU_OTEL_HEADERS: "a=b" });
    controller = createTelemetryController(locked.helm.config);
    sync = startProcessTracing({
      db: locked.db,
      helm: locked.helm,
      fetch: locked.fetch,
      controller,
      envelope: undefined,
      process: "scheduler",
      log: logSink().log,
      env: locked.schedEnv,
      intervalMs: 3_600_000,
    });
    await sync.refresh();
    // Locked: the Helm values stay in force whatever the console stored.
    expect(controller.current()).toMatchObject({ enabled: true, headers: { a: "b" } });
    sync.stop();
    await controller.shutdown();

    const plain = schedulerWith(off);
    controller = createTelemetryController(plain.helm.config);
    sync = startProcessTracing({
      db: plain.db,
      helm: plain.helm,
      fetch: plain.fetch,
      controller,
      envelope: undefined,
      process: "scheduler",
      log: logSink().log,
      env: plain.schedEnv,
      intervalMs: 3_600_000,
    });
    await sync.refresh();
    expect(controller.current().enabled).toBe(false);
  });

  it("without the server's URL and key, keeps reading the database (Helm-only installs)", async () => {
    const { helm } = schedulerWith(undefined);
    controller = createTelemetryController({ ...helm.config, enabled: false });
    sync = startProcessTracing({
      db: dbWith(undefined),
      helm,
      controller,
      envelope: undefined,
      process: "scheduler",
      log: logSink().log,
      env: { KAIJU_OTEL_ENDPOINT: endpoint },
      intervalMs: 3_600_000,
    });
    await sync.refresh();
    expect(controller.current()).toMatchObject({ enabled: true, endpoint });
  });
});
