/**
 * Console homes: summary tiles (`GET /v1/team/summary`, `GET /v1/site/summary`, KOBE-852). One
 * entry per tile the caller's role may open; figures for the last 24 hours (`day`) and 7 days
 * (`week`). A tile whose figures failed comes with `error: true` and no `data`. The numeric tiles
 * also carry `trend`, a daily series over `range` in the viewer's time zone (KOBE-978).
 */
import { apiRequest, type ApiResult } from "../../api/client";
import type { Trend, TrendRange } from "../trend";

/** The tiles with a daily series and a sparkline (KOBE-978, SP-1). */
export interface Trended {
  /** Absent from an older server. */
  readonly trend?: Trend;
}

export interface Windowed<T> {
  readonly day: T;
  readonly week: T;
}

export interface RunFigures {
  readonly runs: number;
  readonly conversations: number;
  readonly failedRuns: number;
}

export interface FailureFigures extends RunFigures {
  /** null on the Site home (tool calls are counted per Workspace only). */
  readonly toolCalls: number | null;
  readonly failedToolCalls: number | null;
}

export interface UsageFigures {
  readonly calls: number;
  readonly tokens: number;
  readonly costUsd: number;
}

export interface BudgetFigures {
  readonly monthlyUsd: number | null;
  readonly monthlyTokens: number | null;
  readonly monthUsd: number;
  readonly monthTokens: number;
}

export interface ApprovalFigures {
  readonly asked: number;
  readonly answered: number;
  /** null with no answers, and on the Site home (medians don't add up). */
  readonly medianAnswerSeconds: number | null;
}

export interface WorkspaceRow {
  readonly teamId: string;
  readonly name: string;
  readonly runs: number;
  readonly failedRuns: number;
  readonly failureRate: number | null;
  readonly costUsd: number;
}

/** `not_configured` (KOBE-948): a feature not set up; listed, never counted in the overall. */
export type CheckStatus = "green" | "yellow" | "red" | "unknown" | "not_configured";

export interface SystemCheck {
  readonly id: string;
  readonly title: string;
  readonly status: CheckStatus;
  readonly label: string;
}

export interface TileData {
  readonly runs: Windowed<RunFigures> & Trended;
  readonly failures: Windowed<FailureFigures> & Trended;
  readonly usage: Windowed<UsageFigures> & { readonly budget: BudgetFigures } & Trended;
  readonly approvals: Windowed<ApprovalFigures> & Trended;
  readonly provider_errors: Windowed<{ readonly calls: number; readonly errors: number }> &
    Trended & {
      readonly providers: readonly {
        readonly provider: string;
        readonly day: number;
        readonly week: number;
      }[];
    };
  readonly top_skills: {
    readonly skills: readonly {
      readonly name: string;
      readonly source: string;
      readonly day: number;
      readonly week: number;
    }[];
  };
  readonly workspaces: {
    readonly bySpend: readonly WorkspaceRow[];
    readonly byFailureRate: readonly WorkspaceRow[];
  };
  readonly system_health: { readonly status: CheckStatus; readonly checks: readonly SystemCheck[] };
}

export type TileKind = keyof TileData;

export type Tile = {
  readonly [K in TileKind]:
    | { readonly kind: K; readonly href: string | null; readonly data: TileData[K] }
    | { readonly kind: K; readonly href: string | null; readonly error: true };
}[TileKind];

export interface Summary {
  /** Unknown kinds (a newer server) are skipped by the page. */
  readonly tiles: readonly Tile[];
  /** The series' range and time zone; absent from an older server. */
  readonly range?: {
    readonly days: number;
    readonly timeZone: string;
    /** True when the browser's zone was not known to the database and the days are UTC days. */
    readonly timeZoneFallback?: boolean;
  };
  readonly windows: { readonly day: string; readonly week: string };
  readonly generatedAt: string;
}

/** The browser's IANA time zone (the series count the viewer's calendar days); UTC if unknown. */
export function viewerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** `?days=7&tz=Europe%2FLondon` */
export function summaryQuery(days: TrendRange, timeZone: string = viewerTimeZone()): string {
  return `?${new URLSearchParams({ days: String(days), tz: timeZone }).toString()}`;
}

export function getTeamSummary(teamId: string, days: TrendRange): Promise<ApiResult<Summary>> {
  return apiRequest<Summary>(`/v1/team/summary${summaryQuery(days)}`, { teamId });
}

export function getSiteSummary(days: TrendRange): Promise<ApiResult<Summary>> {
  return apiRequest<Summary>(`/v1/site/summary${summaryQuery(days)}`);
}
