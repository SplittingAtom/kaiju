import { z } from "zod";
import { parseCollectorEgress, type CollectorEgress } from "./collector-egress.js";
import { loadTelemetryConfig, type TelemetryConfig } from "./config.js";
import { createTelemetryController, type TelemetryController } from "./controller.js";
import type { InitOptions } from "./init.js";

/**
 * Tracing configured in the Site console (KOBE-643) for the processes that hold no envelope key:
 * the MCP proxy, the egress proxy and the model gateway ask the server's internal listener for
 * the configuration in force (with their own internal key, `KAIJU_OTEL_CONFIG_URL` and
 * `KAIJU_OTEL_CONFIG_KEY`) every {@link REMOTE_POLL_MS} and apply it without a restart. Until the
 * first answer, and whenever the server cannot be reached, the last configuration stays (at
 * start: the Helm values). Sandboxes never reach this route.
 */
export const REMOTE_CONFIG_PATH = "/internal/v1/telemetry/config";
/**
 * Relay mode (`KAIJU_OTEL_RELAY=true`, the egress proxy): the process never dials a collector. It
 * exports OTLP to this path on the server's internal listener (with its internal key), and the
 * server forwards to the collector in force. The egress proxy carries sandbox traffic, so its
 * NetworkPolicy never admits a collector and it never holds the collector's credentials.
 */
export const RELAY_PATH = "/internal/v1/telemetry/relay";
export const REMOTE_POLL_MS = 30_000;
const REMOTE_TIMEOUT_MS = 5_000;

export const remoteTelemetrySchema = z.strictObject({
  enabled: z.boolean(),
  endpoint: z.string().max(2048).nullable(),
  headers: z.record(z.string().max(256), z.string().max(8192)),
  captureContent: z.boolean(),
  /** The endpoint came from the Site console: connect only inside `telemetry.allowedEgress`. */
  restricted: z.boolean(),
});
export type RemoteTelemetry = z.infer<typeof remoteTelemetrySchema>;

/** The service's configuration for an answer of the server. */
export function remoteToConfig(
  remote: RemoteTelemetry,
  serviceName: string,
  allowedEgress: readonly CollectorEgress[],
): TelemetryConfig {
  const off: TelemetryConfig = { enabled: false, headers: {}, captureContent: false, serviceName };
  if (!remote.enabled || remote.endpoint === null) return off;
  let url: URL;
  try {
    url = new URL(remote.endpoint);
  } catch {
    return off;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return off;
  if (remote.restricted && allowedEgress.length === 0) return off;
  return {
    enabled: true,
    endpoint: remote.endpoint.replace(/\/+$/, ""),
    headers: { ...remote.headers },
    captureContent: remote.captureContent,
    serviceName,
    ...(remote.restricted ? { restrictTo: allowedEgress } : {}),
  };
}

export interface RemoteLog {
  warn(fields: Record<string, unknown>, message: string): void;
  info(fields: Record<string, unknown>, message: string): void;
}

/** A configuration as relay mode exports it: to the server, with the internal key only. */
export function relayConfig(
  config: TelemetryConfig,
  serverUrl: string,
  key: string,
): TelemetryConfig {
  if (!config.enabled) return config;
  return {
    enabled: true,
    endpoint: `${serverUrl}${RELAY_PATH}`,
    headers: { authorization: `Bearer ${key}` },
    captureContent: config.captureContent,
    serviceName: config.serviceName,
  };
}

export interface StartTelemetryOptions extends InitOptions {
  readonly fetch?: typeof fetch;
  readonly pollMs?: number;
  readonly log?: RemoteLog;
}

export interface TelemetryHandle {
  readonly controller: TelemetryController;
  /** Asks the server now (tests; the timer does this every poll interval). */
  refresh(): Promise<void>;
  shutdown(): Promise<void>;
}

export interface FollowServerOptions {
  readonly fetch?: typeof fetch;
  readonly pollMs?: number;
  readonly log?: RemoteLog;
  /** Relay mode: what the server answers is reshaped to export through the relay route. */
  readonly shape?: (config: TelemetryConfig) => TelemetryConfig;
  /** Relay mode: the server applies the allowed list itself. */
  readonly relay?: boolean;
}

export interface ServerTelemetryFollow {
  /** Asks the server now (tests; the timer does this every poll interval). */
  refresh(): Promise<void>;
  stop(): void;
}

/**
 * Keeps `controller` on the server's configuration in force (`KAIJU_OTEL_CONFIG_URL`,
 * `KAIJU_OTEL_CONFIG_KEY`), asking every {@link REMOTE_POLL_MS}; undefined when either is unset.
 * The proxies and the gateway use it through {@link startTelemetry}; the scheduler (KOBE-932),
 * which holds no envelope key and so cannot open headers sealed in the Site console, uses it with
 * the controller it already built. The key and the answer are never logged.
 */
export function followServerTelemetry(
  controller: TelemetryController,
  env: Readonly<Record<string, string | undefined>>,
  options: FollowServerOptions = {},
): ServerTelemetryFollow | undefined {
  const url = env.KAIJU_OTEL_CONFIG_URL?.trim().replace(/\/+$/, "");
  const key = env.KAIJU_OTEL_CONFIG_KEY?.trim();
  if (!url || !key) return undefined;
  const allowedEgress = parseCollectorEgress(env.KAIJU_OTEL_ALLOWED_EGRESS);
  const serviceName = controller.current().serviceName;
  const shape = options.shape ?? ((c: TelemetryConfig) => c);
  const doFetch = options.fetch ?? fetch;
  let failing = false;
  let inFlight: Promise<void> | undefined;
  const ask = async () => {
    let status: number | null = null;
    try {
      const res = await doFetch(`${url}${REMOTE_CONFIG_PATH}`, {
        headers: { authorization: `Bearer ${key}`, accept: "application/json" },
        signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
      });
      status = res.status;
      if (!res.ok) throw new Error("status");
      const parsed = remoteTelemetrySchema.parse(await res.json());
      failing = false;
      const changed = await controller.apply(
        shape(
          remoteToConfig(
            options.relay ? { ...parsed, restricted: false } : parsed,
            serviceName,
            allowedEgress,
          ),
        ),
      );
      if (changed) {
        options.log?.info(
          { enabled: controller.current().enabled },
          "tracing configuration applied from the server",
        );
      }
    } catch {
      // Never log the answer or the key: the status alone says what went wrong.
      if (!failing) {
        options.log?.warn({ status }, "tracing configuration unavailable; keeping the current one");
      }
      failing = true;
    }
  };
  // One question at a time: a caller during a call waits for it.
  const refresh = () =>
    (inFlight ??= ask().finally(() => {
      inFlight = undefined;
    }));
  const timer = setInterval(() => void refresh(), options.pollMs ?? REMOTE_POLL_MS);
  timer.unref();
  void refresh();
  return { refresh, stop: () => clearInterval(timer) };
}

/**
 * Starts tracing from the Helm values (`KAIJU_OTEL_*`) and, when `KAIJU_OTEL_CONFIG_URL` and
 * `KAIJU_OTEL_CONFIG_KEY` are set, follows the server's configuration from then on.
 */
export function startTelemetry(
  env: Readonly<Record<string, string | undefined>>,
  service: string,
  options: StartTelemetryOptions = {},
): TelemetryHandle {
  const url = env.KAIJU_OTEL_CONFIG_URL?.trim().replace(/\/+$/, "");
  const key = env.KAIJU_OTEL_CONFIG_KEY?.trim();
  const relay = env.KAIJU_OTEL_RELAY?.trim() === "true";
  if (relay && (!url || !key)) {
    throw new Error(
      "Invalid configuration: KAIJU_OTEL_RELAY needs KAIJU_OTEL_CONFIG_URL and KAIJU_OTEL_CONFIG_KEY",
    );
  }
  const shape = (c: TelemetryConfig) => (relay && url && key ? relayConfig(c, url, key) : c);
  const controller = createTelemetryController(shape(loadTelemetryConfig(env, service)), options);
  // Relayed spans leave through the server, which applies the allowed list itself.
  const follow = followServerTelemetry(controller, env, {
    shape,
    relay,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.pollMs !== undefined ? { pollMs: options.pollMs } : {}),
    ...(options.log ? { log: options.log } : {}),
  });
  if (!follow) {
    return { controller, refresh: () => Promise.resolve(), shutdown: () => controller.shutdown() };
  }
  return {
    controller,
    refresh: follow.refresh,
    async shutdown() {
      follow.stop();
      await controller.shutdown();
    },
  };
}
