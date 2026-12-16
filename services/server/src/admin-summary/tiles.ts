import type {
  ApprovalFigures,
  BudgetFigures,
  ProviderErrors,
  RunFigures,
  SkillUses,
  ToolCallFigures,
  UsageFigures,
  Windowed,
} from "./queries.js";
import type { CheckStatus, SystemCheckOutcome } from "../system-health/checks.js";
import type { Trend } from "./trends.js";

/**
 * The summary tiles of the console homes (KOBE-852, AO-3): one entry per tile the caller may see,
 * each with the page that has the detail. A tile whose figures failed to load comes back as
 * `{kind, href, error: true}` while the others still show (the KOBE-850 pattern).
 */
export const TEAM_TILE_KINDS = [
  "runs",
  "failures",
  "usage",
  "approvals",
  "provider_errors",
  "top_skills",
] as const;
export const SITE_TILE_KINDS = [
  "runs",
  "failures",
  "usage",
  "approvals",
  "provider_errors",
  "workspaces",
  "system_health",
] as const;

export type TeamTileKind = (typeof TEAM_TILE_KINDS)[number];
export type SiteTileKind = (typeof SITE_TILE_KINDS)[number];

/**
 * A numeric tile's daily series (KOBE-978): runs, failed runs, spend (USD), approvals asked and
 * provider errors over the range the caller asked for, in their time zone.
 */
export interface Trended {
  readonly trend: Trend;
}

export interface TileData {
  readonly runs: Windowed<RunFigures> & Trended;
  /** Failed runs and tool calls; the Site leaves tool calls out (null). */
  readonly failures: Windowed<RunFigures & { [K in keyof ToolCallFigures]: number | null }> &
    Trended;
  readonly usage: Windowed<Omit<UsageFigures, "providerErrors">> & {
    readonly budget: BudgetFigures;
  } & Trended;
  readonly approvals: Windowed<ApprovalFigures> & Trended;
  readonly provider_errors: Windowed<{ readonly calls: number; readonly errors: number }> & {
    readonly providers: readonly ProviderErrors[];
  } & Trended;
  readonly top_skills: { readonly skills: readonly SkillUses[] };
  readonly workspaces: {
    /** Top five by spend over 7 days. */
    readonly bySpend: readonly WorkspaceRow[];
    /** Top five by failed-run share over 7 days (Workspaces with at least MIN_RUNS runs). */
    readonly byFailureRate: readonly WorkspaceRow[];
  };
  readonly system_health: {
    readonly status: CheckStatus;
    readonly checks: readonly SystemCheckOutcome[];
  };
}

export interface WorkspaceRow {
  readonly teamId: string;
  readonly name: string;
  readonly runs: number;
  readonly failedRuns: number;
  /** failedRuns / runs, 0..1; null without runs. */
  readonly failureRate: number | null;
  readonly costUsd: number;
}

export type Tile<K extends keyof TileData = keyof TileData> = {
  readonly [P in K]:
    | { readonly kind: P; readonly href: string | null; readonly data: TileData[P] }
    | { readonly kind: P; readonly href: string | null; readonly error: true };
}[K];

/** Wraps a tile's load: its data, or its failure (logged once; no detail reaches the caller). */
export async function settleTile<K extends keyof TileData>(
  kind: K,
  href: string | null,
  load: () => Promise<TileData[K]>,
  onError: (kind: string, err: unknown) => void,
): Promise<Tile<K>> {
  try {
    return { kind, href, data: await load() } as Tile<K>;
  } catch (err) {
    onError(kind, err);
    return { kind, href, error: true } as Tile<K>;
  }
}
