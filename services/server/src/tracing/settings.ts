import { sql, type Envelope, type KaijuDb, type KaijuTx } from "@kaiju/db";
import {
  loadTelemetryConfig,
  parseCollectorEgress,
  type CollectorEgress,
  type RemoteTelemetry,
  type TelemetryConfig,
} from "@kaiju/telemetry";
import { z } from "zod";

/**
 * Tracing set in the Site console (KOBE-643, Site console → System → Observability). The Helm
 * values (`telemetry.*`, read from `KAIJU_OTEL_*`) are the initial configuration; the first save
 * in the console stores the whole setting in `site_settings` (key {@link TRACING_SETTING_KEY},
 * JSON) and from then on it is the configuration in force, unless Helm locks it
 * (`telemetry.locked`, `KAIJU_OTEL_LOCKED=true`): then the Helm values are always in force and the
 * page is read-only. Auth headers entered in the console are sealed with the site envelope and
 * never returned; Helm's stay in their Secret. Headers belong to their endpoint: changing the
 * endpoint without entering headers drops them (Helm's apply again only to Helm's endpoint).
 */
export const TRACING_SETTING_KEY = "tracing";

/** A site-wide record has no team: the envelope binds to the nil team id. */
const SITE_TEAM = "00000000-0000-0000-0000-000000000000";
export const TRACING_HEADERS_CONTEXT = {
  teamId: SITE_TEAM,
  kind: "tracing_headers",
  recordId: TRACING_SETTING_KEY,
} as const;

/** What the Helm chart set: the initial configuration, the lock and the allowed destinations. */
export interface TracingHelm {
  readonly config: TelemetryConfig;
  readonly locked: boolean;
  readonly allowedEgress: readonly CollectorEgress[];
}

export function loadTracingHelm(
  env: Readonly<Record<string, string | undefined>>,
  service: string,
): TracingHelm {
  const locked = env.KAIJU_OTEL_LOCKED?.trim() ?? "";
  if (locked !== "" && locked !== "true" && locked !== "false") {
    throw new Error("Invalid configuration: KAIJU_OTEL_LOCKED must be true or false");
  }
  return {
    config: loadTelemetryConfig(env, service),
    locked: locked === "true",
    allowedEgress: parseCollectorEgress(env.KAIJU_OTEL_ALLOWED_EGRESS),
  };
}

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,256}$/;

const storedSchema = z.strictObject({
  enabled: z.boolean(),
  endpoint: z.string().max(2048).nullable(),
  captureContent: z.boolean(),
  headers: z.discriminatedUnion("source", [
    z.strictObject({ source: z.literal("none") }),
    z.strictObject({ source: z.literal("helm") }),
    z.strictObject({
      source: z.literal("site"),
      sealed: z.string().min(1).max(32_768),
      names: z.array(z.string().regex(HEADER_NAME)).max(32),
    }),
  ]),
});
export type StoredTracing = z.infer<typeof storedSchema>;
export type HeaderSource = StoredTracing["headers"]["source"];

type Reader = Pick<KaijuTx, "execute">;

/** The stored setting; undefined when none was saved (or the row is unreadable). */
export async function readStoredTracing(db: Reader): Promise<StoredTracing | undefined> {
  const res = await db.execute<{ value: string }>(sql`
    SELECT value FROM public.site_settings WHERE key = ${TRACING_SETTING_KEY}`);
  const raw = res.rows[0]?.value;
  if (raw === undefined) return undefined;
  try {
    const parsed = storedSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export async function writeStoredTracing(tx: KaijuTx, value: StoredTracing): Promise<void> {
  const json = JSON.stringify(storedSchema.parse(value));
  await tx.execute(sql`
    INSERT INTO public.site_settings (key, value) VALUES (${TRACING_SETTING_KEY}, ${json})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`);
}

/** The Helm values as a stored setting (what the page shows before the first save). */
export function helmAsStored(helm: TracingHelm): StoredTracing {
  const c = helm.config;
  return {
    enabled: c.enabled,
    endpoint: c.endpoint ?? null,
    captureContent: c.captureContent,
    headers: Object.keys(c.headers).length > 0 ? { source: "helm" } : { source: "none" },
  };
}

/** Where the configuration in force comes from. */
export type TracingSource = "helm" | "site";

export interface EffectiveTracing extends RemoteTelemetry {
  readonly source: TracingSource;
  /** Sealed headers could not be opened (no envelope key, or another key): exported without. */
  readonly headersUnavailable: boolean;
}

/** The setting in force and where it comes from: Helm when locked or never saved. */
export function settingInForce(
  helm: TracingHelm,
  stored: StoredTracing | undefined,
): { readonly source: TracingSource; readonly setting: StoredTracing } {
  if (helm.locked || stored === undefined) return { source: "helm", setting: helmAsStored(helm) };
  return { source: "site", setting: stored };
}

/**
 * The configuration in force, with header values: for the server's own exporter and the internal
 * route the proxies ask. Never for a view.
 */
export function effectiveTracing(
  helm: TracingHelm,
  stored: StoredTracing | undefined,
  envelope: Envelope | undefined,
): EffectiveTracing {
  const { source, setting } = settingInForce(helm, stored);
  let headers: Record<string, string> = {};
  let headersUnavailable = false;
  const h = setting.headers;
  if (h.source === "helm" && setting.endpoint === (helm.config.endpoint ?? null)) {
    headers = { ...helm.config.headers };
  } else if (h.source === "site") {
    try {
      if (!envelope) throw new Error("no envelope");
      headers = JSON.parse(envelope.openString(h.sealed, TRACING_HEADERS_CONTEXT)) as Record<
        string,
        string
      >;
    } catch {
      headersUnavailable = true;
    }
  }
  const endpoint = setting.endpoint;
  return {
    source,
    enabled: setting.enabled && endpoint !== null && !headersUnavailable,
    endpoint,
    headers,
    captureContent: setting.captureContent,
    // Helm's own endpoint is the operator's: its NetworkPolicy was wired by hand.
    restricted: endpoint !== null && endpoint !== (helm.config.endpoint ?? null),
    headersUnavailable,
  };
}

/** The process's exporter configuration for the configuration in force. */
export function telemetryConfigOf(effective: RemoteTelemetry, helm: TracingHelm): TelemetryConfig {
  const serviceName = helm.config.serviceName;
  if (!effective.enabled || effective.endpoint === null) {
    return { enabled: false, headers: {}, captureContent: false, serviceName };
  }
  if (effective.restricted && helm.allowedEgress.length === 0) {
    return { enabled: false, headers: {}, captureContent: false, serviceName };
  }
  return {
    enabled: true,
    endpoint: effective.endpoint,
    headers: { ...effective.headers },
    captureContent: effective.captureContent,
    serviceName,
    ...(effective.restricted ? { restrictTo: helm.allowedEgress } : {}),
  };
}

/**
 * The scheduler holds no envelope key (only the API server does), so it cannot open headers
 * entered in the console: it follows the setting only while it uses the Helm endpoint with the
 * Helm headers (or none), and is off otherwise, never exporting where the setting does not say.
 */
export function schedulerTracing(
  helm: TracingHelm,
  stored: StoredTracing | undefined,
): RemoteTelemetry {
  const { setting } = settingInForce(helm, stored);
  const helmEndpoint = helm.config.endpoint ?? null;
  const usable =
    setting.endpoint !== null &&
    setting.endpoint === helmEndpoint &&
    setting.headers.source !== "site";
  return {
    enabled: setting.enabled && usable,
    endpoint: usable ? setting.endpoint : null,
    headers: usable && setting.headers.source === "helm" ? { ...helm.config.headers } : {},
    captureContent: setting.captureContent,
    restricted: false,
  };
}

/** Reads what is in force now (server: with the envelope; scheduler: `envelope` undefined). */
export async function readEffectiveTracing(
  db: KaijuDb | Reader,
  helm: TracingHelm,
  envelope: Envelope | undefined,
): Promise<EffectiveTracing> {
  return effectiveTracing(helm, await readStoredTracing(db), envelope);
}
