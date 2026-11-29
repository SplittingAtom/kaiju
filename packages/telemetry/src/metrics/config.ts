import { z } from "zod";

/**
 * Metrics configuration (KOBE-854), validated at startup. Without `KAIJU_METRICS_PORT` no
 * listener starts (metrics are still counted in memory, which costs next to nothing). The chart
 * sets the port when `metrics.enabled` and the token from `metrics.bearerTokenSecret`.
 */
const schema = z.object({
  KAIJU_METRICS_PORT: z.coerce
    .number({ error: "KAIJU_METRICS_PORT must be a port number" })
    .int({ error: "KAIJU_METRICS_PORT must be a port number" })
    .min(0, { error: "KAIJU_METRICS_PORT must be a port number" })
    .max(65535, { error: "KAIJU_METRICS_PORT must be a port number" })
    .optional(),
  KAIJU_METRICS_TOKEN: z
    .string()
    .min(16, { error: "KAIJU_METRICS_TOKEN must be at least 16 characters" })
    .optional(),
  KAIJU_METRICS_TEAM_LABEL: z
    .enum(["true", "false"], { error: "KAIJU_METRICS_TEAM_LABEL must be true or false" })
    .default("false"),
});

export interface BuildInfo {
  readonly version: string;
  readonly sha: string;
  readonly date: string;
}

export interface MetricsConfig {
  readonly enabled: boolean;
  readonly port?: number;
  readonly token?: string;
  readonly teamLabel: boolean;
  /** `kaiju-<service>`, the `service` label of `kaiju_build_info`. */
  readonly service: string;
  readonly build: BuildInfo;
}

const blank = (v: string | undefined) => (v?.trim() ? v.trim() : undefined);

export function loadMetricsConfig(
  env: Readonly<Record<string, string | undefined>>,
  service: string,
): MetricsConfig {
  const parsed = schema.safeParse({
    KAIJU_METRICS_PORT: blank(env.KAIJU_METRICS_PORT),
    KAIJU_METRICS_TOKEN: blank(env.KAIJU_METRICS_TOKEN),
    KAIJU_METRICS_TEAM_LABEL: blank(env.KAIJU_METRICS_TEAM_LABEL),
  });
  if (!parsed.success) {
    // Messages only (never the input: the token is a credential).
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${issues}`);
  }
  const d = parsed.data;
  return {
    enabled: d.KAIJU_METRICS_PORT !== undefined,
    ...(d.KAIJU_METRICS_PORT === undefined ? {} : { port: d.KAIJU_METRICS_PORT }),
    ...(d.KAIJU_METRICS_TOKEN === undefined ? {} : { token: d.KAIJU_METRICS_TOKEN }),
    teamLabel: d.KAIJU_METRICS_TEAM_LABEL === "true",
    service: `kaiju-${service}`,
    build: {
      version: blank(env.KAIJU_BUILD_VERSION) ?? "unknown",
      sha: blank(env.KAIJU_BUILD_SHA) ?? "unknown",
      date: blank(env.KAIJU_BUILD_DATE) ?? "unknown",
    },
  };
}
