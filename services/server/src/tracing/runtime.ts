import type { Envelope, KaijuDb } from "@kaiju/db";
import type { TelemetryController } from "@kaiju/telemetry";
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
 * that interval. The proxies and the gateway ask the server's internal listener on their own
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
