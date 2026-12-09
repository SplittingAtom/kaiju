/**
 * Site console → System → System health (`/v1/site/system-health`, site.health.view, KOBE-931).
 * Responses arrive camelized.
 */
import { apiRequest, type ApiResult } from "../../../api/client";
import type { CheckStatus } from "../summary";

export type { CheckStatus };
/** Overall and card status: `not_configured` is never counted (KOBE-948). */
export type SummaryStatus = Exclude<CheckStatus, "not_configured">;
export type CheckCard = "compute" | "storage" | "database" | "services" | "security";

export interface HealthCheck {
  readonly id: string;
  readonly title: string;
  readonly card: CheckCard;
  readonly status: CheckStatus;
  readonly label: string;
  readonly value: string | null;
  /** The rule in force, in words; null when the check has no numbers. */
  readonly threshold: string | null;
  /** The console page that fixes it; null when there is none. */
  readonly href: string | null;
  /** Its anchor in the guide's System health page. */
  readonly docs: string;
  readonly checkedAt: string | null;
  readonly changedAt: string | null;
  /** 96 cells of 15 minutes, oldest first; null before the check's first result. */
  readonly history: readonly (CheckStatus | null)[];
}

export interface HealthCard {
  readonly id: CheckCard;
  readonly title: string;
  readonly status: SummaryStatus;
  readonly summary: string;
  readonly checkedAt: string | null;
}

export interface SystemHealth {
  readonly status: SummaryStatus;
  readonly checkedAt: string | null;
  readonly cards: readonly HealthCard[];
  /** Grouped by card, worst first, not configured last (the server's order). */
  readonly checks: readonly HealthCheck[];
  readonly history: { readonly start: string; readonly cellMinutes: number };
  readonly refreshSeconds: number;
  /** Test installs only: the test threshold override in force. */
  readonly testOverride?: { readonly checks: readonly string[]; readonly expiresAt: string } | null;
  /** On Refresh: false when the Site refreshed less than `refreshSeconds` ago. */
  readonly refreshed?: boolean;
}

export interface NodeRow {
  readonly name: string;
  readonly ready: boolean;
  readonly pressures: readonly string[];
  readonly cpuShare: number | null;
  readonly memoryShare: number | null;
  readonly diskShare: number | null;
}

export interface ServiceRow {
  readonly component: string;
  readonly ready: number;
  readonly desired: number;
  readonly restarts: number | null;
  readonly images: readonly string[];
}

export type DetailTable<T> =
  | { readonly available: true; readonly rows: readonly T[] }
  | { readonly available: false; readonly reason: string };

export interface HealthDetails {
  readonly nodes: DetailTable<NodeRow>;
  readonly services: DetailTable<ServiceRow>;
}

export function getSystemHealth(): Promise<ApiResult<SystemHealth>> {
  return apiRequest("/v1/site/system-health");
}

export function refreshSystemHealth(): Promise<ApiResult<SystemHealth>> {
  return apiRequest("/v1/site/system-health/refresh", { method: "POST" });
}

export function getSystemHealthDetails(): Promise<ApiResult<HealthDetails>> {
  return apiRequest("/v1/site/system-health/details");
}
