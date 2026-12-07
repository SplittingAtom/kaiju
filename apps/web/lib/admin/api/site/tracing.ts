/**
 * Site console: tracing (`/v1/site/tracing`, site.settings.manage; KOBE-643). Header values are
 * write-only: they go out in a save or a test and never come back (names only).
 */
import { apiRequest, type ApiResult } from "../../../api/client";

export interface CollectorEgress {
  readonly cidr: string;
  readonly ports: readonly number[];
}

export interface TracingSetting {
  /** Helm's `telemetry.locked`: the page is read-only. */
  readonly locked: boolean;
  /** `helm` until the first save (or while locked), then `site`. */
  readonly source: "helm" | "site";
  readonly enabled: boolean;
  readonly endpoint: string | null;
  readonly captureContent: boolean;
  readonly headers: {
    readonly source: "none" | "helm" | "site";
    readonly names: readonly string[];
  };
  /** Spans are exported right now. */
  readonly exporting: boolean;
  readonly headersUnavailable: boolean;
  readonly helmEndpoint: string | null;
  readonly allowedEgress: readonly CollectorEgress[];
  readonly canStoreHeaders: boolean;
}

export interface TracingUpdate {
  readonly enabled: boolean;
  readonly endpoint: string | null;
  readonly captureContent: boolean;
  /** Absent keeps the headers; "" or null clears them. */
  readonly headers?: string | null;
}

export interface TracingTestReport {
  readonly ok: boolean;
  readonly outcome: string;
  readonly status: number | null;
  readonly message: string;
  readonly durationMs: number;
}

export function getTracing(): Promise<ApiResult<TracingSetting>> {
  return apiRequest("/v1/site/tracing");
}

export function putTracing(update: TracingUpdate): Promise<ApiResult<TracingSetting>> {
  return apiRequest("/v1/site/tracing", { method: "PUT", json: update });
}

export function testTracing(candidate: {
  readonly endpoint?: string;
  readonly headers?: string;
}): Promise<ApiResult<{ readonly test: TracingTestReport }>> {
  return apiRequest("/v1/site/tracing/test", { method: "POST", json: candidate });
}
