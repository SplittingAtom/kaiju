import type { TelemetryConfig } from "./config.js";
import { initTelemetry, type InitOptions, type Telemetry } from "./init.js";

/**
 * Tracing that can change while the process runs (KOBE-643): the Site console's Observability
 * setting reaches every service, which applies it here. A change shuts the current provider down
 * (flushing its spans to the old endpoint) and starts a new one, or none when tracing is off; an
 * unchanged configuration does nothing. Changes run one at a time, in order.
 */
export interface TelemetryController {
  /** The configuration in force. */
  current(): TelemetryConfig;
  /** Applies a configuration; resolves true when it changed anything. */
  apply(next: TelemetryConfig): Promise<boolean>;
  shutdown(): Promise<void>;
}

/** What makes two configurations the same exporter. */
export function telemetryFingerprint(config: TelemetryConfig): string {
  const headers = Object.entries(config.headers).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify([
    config.enabled,
    config.enabled ? (config.endpoint ?? null) : null,
    config.enabled ? headers : [],
    config.enabled && config.captureContent,
    config.serviceName,
    config.enabled ? (config.restrictTo ?? null) : null,
  ]);
}

export function createTelemetryController(
  initial: TelemetryConfig,
  options: InitOptions = {},
): TelemetryController {
  // A test exporter starts tracing whatever the config says: pass it only when tracing is on.
  const start = (c: TelemetryConfig) => initTelemetry(c, c.enabled ? options : {});
  let config = initial;
  let running: Telemetry = start(initial);
  let queue: Promise<unknown> = Promise.resolve();
  let closed = false;

  const enqueue = <T>(step: () => Promise<T>): Promise<T> => {
    const next = queue.then(step, step);
    queue = next.catch(() => undefined);
    return next;
  };

  return {
    current: () => config,
    apply: (next) =>
      enqueue(async () => {
        if (closed || telemetryFingerprint(next) === telemetryFingerprint(config)) return false;
        const previous = running;
        // Capture switched off: what the old provider still holds leaves without content.
        if (config.captureContent && !(next.enabled && next.captureContent)) {
          previous.dropContent?.();
        }
        config = next;
        try {
          await previous.shutdown();
        } finally {
          running = start(next);
        }
        return true;
      }),
    shutdown: () =>
      enqueue(async () => {
        if (closed) return;
        closed = true;
        await running.shutdown();
      }),
  };
}
