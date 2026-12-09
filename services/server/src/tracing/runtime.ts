import type { Envelope, KaijuDb } from "@kaiju/db";
import { followServerTelemetry, type TelemetryController } from "@kaiju/telemetry";
import type { Logger } from "pino";
import {
  readEffectiveTracing,
  readStoredTracing,
  schedulerTracing,
  telemetryConfigOf,
  type TracingHelm,
} from "./settings.js";

/**
 * Keeps this process's exporter on the tracing setting in force (KOBE-643). The replica that
 * saves a change applies it at once (`refresh`); every replica (and the scheduler) also reads the
 * setting every {@link TRACING_SYNC_MS}, so a change, and a switch-off, reach all of them within
 * that interval (the scheduler asks the server instead, see {@link startProcessTracing}). The proxies and the gateway ask the server's internal listener on their own
 * timer (`@kaiju/telemetry` startTelemetry): both together stay under one minute.
 */
export const TRACING_SYNC_MS = 30_000;

export interface TracingSync {
  refresh(): Promise<void>;
  stop(): void;
}

export interface TracingSyncOptions {
  readonly db: KaijuDb;
  readonly helm: TracingHelm;
  readonly controller: TelemetryController;
  /** The API server's envelope; the scheduler holds none (see `schedulerTracing`). */
  readonly envelope: Envelope | undefined;
  readonly process: "server" | "scheduler";
  readonly log: Logger;
  readonly intervalMs?: number;
}

export function startTracingSync(options: TracingSyncOptions): TracingSync {
  const { db, helm, controller, envelope, log } = options;
  let warnedHeaders = false;
  let failing = false;
  let inFlight: Promise<void> | undefined;
  const once = async () => {
    try {
      const effective =
        options.process === "server"
          ? await readEffectiveTracing(db, helm, envelope)
          : schedulerTracing(helm, await readStoredTracing(db));
      if ("headersUnavailable" in effective && effective.headersUnavailable && !warnedHeaders) {
        warnedHeaders = true;
        log.error(
          "the tracing auth headers set in the Site console cannot be opened (envelope key missing or replaced): tracing is off until they are entered again",
        );
      }
      failing = false;
      const changed = await controller.apply(telemetryConfigOf(effective, helm));
      if (changed) {
        log.info({ enabled: controller.current().enabled }, "tracing configuration applied");
      }
    } catch (err) {
      if (!failing) log.warn({ err }, "tracing setting could not be read; keeping the current one");
      failing = true;
    }
  };
  const refresh = () =>
    (inFlight ??= once().finally(() => {
      inFlight = undefined;
    }));
  const timer = setInterval(() => void refresh(), options.intervalMs ?? TRACING_SYNC_MS);
  timer.unref();
  void refresh();
  return { refresh, stop: () => clearInterval(timer) };
}

export interface ProcessTracingOptions extends TracingSyncOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Tests: reaches the server's internal route. */
  readonly fetch?: typeof fetch;
}

/**
 * The process's tracing sync. The scheduler (KOBE-932) holds no envelope key, so with the chart
 * (`KAIJU_OTEL_CONFIG_URL` and `KAIJU_OTEL_CONFIG_KEY`, its own internal key) it asks the
 * server's internal listener for the configuration in force, headers sealed in the Site console
 * included, like the MCP proxy and the gateway; until the first answer, and while the server
 * cannot be reached, it keeps the configuration it has (at start: the Helm values). Without them
 * it reads the database and follows the setting only while it uses the Helm endpoint and headers.
 */
export function startProcessTracing(options: ProcessTracingOptions): TracingSync {
  if (options.process === "scheduler") {
    const follow = followServerTelemetry(options.controller, options.env, {
      log: options.log,
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.intervalMs !== undefined ? { pollMs: options.intervalMs } : {}),
    });
    if (follow) return follow;
  }
  return startTracingSync(options);
}
