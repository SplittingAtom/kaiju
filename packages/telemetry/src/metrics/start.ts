import { kaijuMetrics, metrics } from "./catalog.js";
import type { MetricsConfig } from "./config.js";
import { startMetricsServer } from "./server.js";

export interface RunningMetrics {
  /** The listener's port, when it listens. */
  readonly port?: number;
  close(): Promise<void>;
}

/**
 * Applies the metrics config at startup (KOBE-854): build info, the team switch, and the
 * `/metrics` listener on its own port when one is configured. Rejects when the port is taken.
 */
export async function startMetrics(
  config: MetricsConfig,
  options: { readonly onError?: (err: unknown) => void } = {},
): Promise<RunningMetrics> {
  metrics.configure({ teamLabel: config.teamLabel });
  kaijuMetrics.buildInfo.set(
    {
      component: config.service,
      version: config.build.version,
      build_sha: config.build.sha,
      build_date: config.build.date,
      build_number: config.build.number,
    },
    1,
  );
  if (!config.enabled || config.port === undefined) return { close: () => Promise.resolve() };
  const server = await startMetricsServer({
    registry: metrics,
    port: config.port,
    ...(config.token === undefined ? {} : { token: config.token }),
    ...(options.onError ? { onError: options.onError } : {}),
  });
  return { port: server.port, close: () => server.close() };
}
