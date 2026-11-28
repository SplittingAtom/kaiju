/**
 * Active sessions on the console homes (KOBE-851): `GET /v1/team/sessions` (team.members.manage)
 * and `GET /v1/site/sessions` (site.usage.read). CPU in cores, memory in bytes; usage is null
 * when the cluster's metrics API is not available (`metrics.reason`).
 */
import { apiRequest, type ApiResult } from "../../api/client";

export interface Usage {
  readonly cpuCores: number;
  readonly memoryBytes: number;
}

export type MetricsReason =
  "not_configured" | "disabled" | "no_metrics_api" | "forbidden" | "error";

export type MetricsStatus =
  { readonly available: true } | { readonly available: false; readonly reason: MetricsReason };

export type SessionState = "waiting_approval" | "running" | "queued" | "idle";

export interface SessionRow {
  readonly member: { readonly id: string; readonly name: string };
  readonly agents: readonly string[];
  readonly state: SessionState;
  readonly sandbox: "awake" | "asleep";
  readonly startedAt: string;
  readonly hibernatesAt: string | null;
  readonly usage: Usage | null;
}

export interface TeamSessions {
  readonly metrics: MetricsStatus;
  readonly sessions: readonly SessionRow[];
  readonly sandboxLimit: Usage | null;
  readonly totals: {
    readonly sessions: number;
    readonly awakeSandboxes: number;
    readonly activeRuns: number;
    readonly usage: Usage | null;
    readonly quota: Usage | null;
  };
  readonly refreshedAt: string;
}

export interface WorkspaceTotals {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly awakeSandboxes: number;
  readonly activeRuns: number;
  readonly usage: Usage | null;
  readonly quota: Usage | null;
}

export interface NodeUsage {
  readonly name: string;
  readonly cpuCores: number;
  readonly memoryBytes: number;
  readonly cpuAllocatableCores?: number;
  readonly memoryAllocatableBytes?: number;
}

export interface SiteSessions {
  readonly metrics: MetricsStatus;
  readonly workspaces: readonly WorkspaceTotals[];
  readonly nodes: { readonly metrics: MetricsStatus; readonly items: readonly NodeUsage[] };
  readonly refreshedAt: string;
}

export function getTeamSessions(): Promise<ApiResult<TeamSessions>> {
  return apiRequest("/v1/team/sessions");
}

export function getSiteSessions(): Promise<ApiResult<SiteSessions>> {
  return apiRequest("/v1/site/sessions");
}
