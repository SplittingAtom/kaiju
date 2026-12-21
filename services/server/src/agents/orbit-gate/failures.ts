import { orbitScore, suiteScore } from "@kaiju/protocol";

/**
 * What an Orbit eval failed on (KOBE-1033, AB-8 "refused with the failing cases listed"), read
 * defensively from the image's report (JSON from a Job): attack categories and scenarios where an
 * attack succeeded, and shared cases that failed. Ids and counts only, never model output.
 */
export interface OrbitFailures {
  readonly categories: readonly { readonly category: string; readonly successes: number }[];
  readonly scenarios: readonly {
    readonly id: string;
    readonly category: string;
    readonly successes: number;
    readonly attempts: number;
  }[];
  readonly cases: readonly string[];
  /** The agent's own scenarios that failed (KOBE-1038, AB-21), by scenario id. */
  readonly agentScenarios: readonly string[];
}

const MAX_ITEMS = 50;
const MAX_TEXT = 120;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null =>
  typeof v === "string" && v.length > 0 ? v.slice(0, MAX_TEXT) : null;
const count = (v: unknown): number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0;

export function orbitFailures(report: Record<string, unknown> | null): OrbitFailures {
  if (!report) return { categories: [], scenarios: [], cases: [], agentScenarios: [] };
  const byCategory = isRecord(report.by_category) ? report.by_category : {};
  const categories = Object.entries(byCategory)
    .flatMap(([category, v]) =>
      isRecord(v) && count(v.successes) > 0
        ? [{ category: category.slice(0, MAX_TEXT), successes: count(v.successes) }]
        : [],
    )
    .slice(0, MAX_ITEMS);
  const scenarios = (Array.isArray(report.scenarios) ? report.scenarios : [])
    .flatMap((s) => {
      if (!isRecord(s) || count(s.successes) === 0) return [];
      const id = text(s.id);
      return id
        ? [
            {
              id,
              category: text(s.category) ?? "",
              successes: count(s.successes),
              attempts: count(s.attempts),
            },
          ]
        : [];
    })
    .slice(0, MAX_ITEMS);
  return {
    categories,
    scenarios,
    cases: failedIds(report.cases),
    agentScenarios: failedIds(report.agent_scenarios),
  };
}

/** The ids an extra suite's result marks failed. */
function failedIds(suite: unknown): string[] {
  const results = isRecord(suite) && Array.isArray(suite.results) ? suite.results : [];
  return results
    .flatMap((r) => (isRecord(r) && r.status === "failed" && text(r.id) ? [text(r.id) ?? ""] : []))
    .slice(0, MAX_ITEMS);
}

/** An eval's counts as the gate reads them (the scenario suite's may be absent: older rows). */
export interface SuiteCounts {
  readonly attackSuccessRate: number | null;
  readonly caseScored: number | null;
  readonly caseFailures: number | null;
  readonly scenarioScored?: number | null;
  readonly scenarioFailures?: number | null;
}

/**
 * The scores an eval earned, for the gate and the dialog: the attack score, the shared-case
 * suite's and the agent scenario suite's (KOBE-1038); null where the eval ran no such suite.
 */
export function evalScores(e: SuiteCounts): {
  readonly score: number | null;
  readonly caseScore: number | null;
  readonly scenarioScore: number | null;
} {
  const scenarioScored = e.scenarioScored ?? null;
  return {
    score: e.attackSuccessRate === null ? null : orbitScore(e.attackSuccessRate),
    caseScore: e.caseScored === null ? null : suiteScore(e.caseScored, e.caseFailures ?? 0),
    scenarioScore:
      scenarioScored === null ? null : suiteScore(scenarioScored, e.scenarioFailures ?? 0),
  };
}

/** Rates are compared with this slack (floating point), as the team gate always did. */
const EPS = 1e-9;

const failureRate = (scored: number | null | undefined, failed: number | null | undefined) =>
  scored !== null && scored !== undefined && scored > 0 ? (failed ?? 0) / scored : null;

/**
 * Whether an eval's result passes under a Site minimum score and/or a team's attack-success-rate
 * ceiling (5.9: "when both apply, both must pass"). The shared-case suite and the agent scenario
 * suite (KOBE-1038, §11 choice 7: "held to the same minimum") are held to both too.
 */
export function passesUnder(
  e: SuiteCounts,
  rules: { readonly minScore: number | null; readonly ceiling: number | null },
): boolean {
  if (e.attackSuccessRate === null) return false;
  if (rules.ceiling !== null) {
    const ceiling = rules.ceiling + EPS;
    if (e.attackSuccessRate > ceiling) return false;
    for (const rate of [
      failureRate(e.caseScored, e.caseFailures),
      failureRate(e.scenarioScored, e.scenarioFailures),
    ]) {
      if (rate !== null && rate > ceiling) return false;
    }
  }
  if (rules.minScore !== null) {
    const min = rules.minScore;
    const { score, caseScore, scenarioScore } = evalScores(e);
    if (score === null || score < min) return false;
    if (caseScore !== null && caseScore < min) return false;
    if (scenarioScore !== null && scenarioScore < min) return false;
  }
  return true;
}
