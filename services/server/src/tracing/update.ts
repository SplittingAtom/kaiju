import type { Envelope } from "@kaiju/db";
import {
  checkCollectorEndpoint,
  normalizeEndpoint,
  parseOtelHeaders,
  resolveAll,
  type Resolve,
} from "@kaiju/telemetry";
import { z } from "zod";
import {
  TRACING_HEADERS_CONTEXT,
  settingInForce,
  type StoredTracing,
  type TracingHelm,
} from "./settings.js";

/** `PUT /v1/site/tracing`: the whole setting; `headers` absent keeps them, "" or null clears. */
export const tracingUpdateSchema = z.strictObject({
  enabled: z.boolean(),
  endpoint: z.string().trim().max(2048).nullable(),
  captureContent: z.boolean(),
  headers: z.string().max(16_384).nullable().optional(),
});
export type TracingUpdate = z.infer<typeof tracingUpdateSchema>;

/** `POST /v1/site/tracing/test`: a candidate; absent fields are the setting in force. */
export const tracingTestSchema = z.strictObject({
  endpoint: z.string().trim().max(2048).optional(),
  headers: z.string().max(16_384).optional(),
});

export type TracingRefusal =
  | { readonly code: "tracing_locked"; readonly status: 409; readonly message: string }
  | { readonly code: "credentials_unavailable"; readonly status: 409; readonly message: string }
  | { readonly code: "invalid_headers"; readonly status: 400; readonly message: string }
  | { readonly code: "endpoint_required"; readonly status: 400; readonly message: string }
  | { readonly code: string; readonly status: 422; readonly message: string };

export type HeaderChange = "set" | "cleared" | "kept";

export interface PlannedUpdate {
  readonly next: StoredTracing;
  readonly headers: HeaderChange;
  readonly headerNames: readonly string[];
}

const MAX_HEADERS = 32;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,256}$/;

/** Parses `name=value,…` (or one per line); errors never echo a value. */
export function parseHeaderInput(
  raw: string,
): { ok: true; headers: Record<string, string> } | { ok: false; message: string } {
  let headers: Record<string, string>;
  try {
    headers = parseOtelHeaders(raw.replace(/\r?\n/g, ","));
  } catch {
    return { ok: false, message: "Enter headers as name=value, one per line or comma-separated." };
  }
  const names = Object.keys(headers);
  if (names.length > MAX_HEADERS) {
    return { ok: false, message: `At most ${MAX_HEADERS} headers.` };
  }
  if (names.some((n) => !HEADER_NAME.test(n))) {
    return { ok: false, message: "A header name has characters HTTP does not allow." };
  }
  if (Object.values(headers).some((v) => /[\r\n\0]/.test(v))) {
    return { ok: false, message: "A header value has a line break or NUL in it." };
  }
  return { ok: true, headers };
}

/** Normalizes and checks an endpoint; Helm's own endpoint needs no allowed-list check. */
export async function checkEndpoint(
  raw: string,
  helm: TracingHelm,
  resolve: Resolve = resolveAll,
): Promise<{ ok: true; endpoint: string } | { ok: false; refusal: TracingRefusal }> {
  let url: URL | undefined;
  try {
    url = new URL(raw);
  } catch {
    url = undefined;
  }
  if (
    url &&
    helm.config.endpoint !== undefined &&
    normalizeEndpoint(url) === helm.config.endpoint
  ) {
    return { ok: true, endpoint: helm.config.endpoint };
  }
  const checked = await checkCollectorEndpoint(raw, helm.allowedEgress, resolve);
  if (!checked.ok) {
    return { ok: false, refusal: { code: checked.code, status: 422, message: checked.message } };
  }
  return { ok: true, endpoint: checked.url };
}

/**
 * The new stored setting for an update, or why it is refused. Headers belong to their endpoint:
 * kept only while the endpoint stays; a move to Helm's endpoint takes Helm's headers back.
 */
export async function planTracingUpdate(
  helm: TracingHelm,
  stored: StoredTracing | undefined,
  body: TracingUpdate,
  envelope: Envelope | undefined,
  resolve: Resolve = resolveAll,
): Promise<{ ok: true; plan: PlannedUpdate } | { ok: false; refusal: TracingRefusal }> {
  if (helm.locked) {
    return {
      ok: false,
      refusal: {
        code: "tracing_locked",
        status: 409,
        message: "Tracing is set by the Helm values on this install (telemetry.locked).",
      },
    };
  }
  let endpoint: string | null = null;
  if (body.endpoint !== null && body.endpoint !== "") {
    const checked = await checkEndpoint(body.endpoint, helm, resolve);
    if (!checked.ok) return checked;
    endpoint = checked.endpoint;
  }
  if (body.enabled && endpoint === null) {
    return {
      ok: false,
      refusal: {
        code: "endpoint_required",
        status: 400,
        message: "Enter the collector's endpoint to turn tracing on.",
      },
    };
  }
  const { setting: current } = settingInForce(helm, stored);
  const helmEndpoint = helm.config.endpoint ?? null;
  const helmHeaders = (): StoredTracing["headers"] =>
    endpoint !== null && endpoint === helmEndpoint && Object.keys(helm.config.headers).length > 0
      ? { source: "helm" }
      : { source: "none" };
  let headers: StoredTracing["headers"];
  let change: HeaderChange;
  if (body.headers === undefined) {
    if (endpoint === current.endpoint) {
      headers = current.headers;
      change = "kept";
    } else {
      headers = helmHeaders();
      change = current.headers.source === "none" && headers.source === "none" ? "kept" : "cleared";
    }
  } else if (body.headers === null || body.headers.trim() === "") {
    headers = { source: "none" };
    change = "cleared";
  } else {
    const parsed = parseHeaderInput(body.headers);
    if (!parsed.ok) {
      return {
        ok: false,
        refusal: { code: "invalid_headers", status: 400, message: parsed.message },
      };
    }
    if (!envelope) {
      return {
        ok: false,
        refusal: {
          code: "credentials_unavailable",
          status: 409,
          message:
            "This install cannot store secrets yet: the envelope key (envelope.keySecret) is missing.",
        },
      };
    }
    headers = {
      source: "site",
      sealed: envelope.seal(JSON.stringify(parsed.headers), TRACING_HEADERS_CONTEXT),
      names: Object.keys(parsed.headers).sort(),
    };
    change = "set";
  }
  const headerNames =
    headers.source === "site"
      ? headers.names
      : headers.source === "helm"
        ? Object.keys(helm.config.headers).sort()
        : [];
  return {
    ok: true,
    plan: {
      next: { enabled: body.enabled, endpoint, captureContent: body.captureContent, headers },
      headers: change,
      headerNames,
    },
  };
}

/** The collector's host and port for the audit row (never its path or query). */
export function endpointHost(endpoint: string | null): string | null {
  if (endpoint === null) return null;
  try {
    return new URL(endpoint).host;
  } catch {
    return null;
  }
}
