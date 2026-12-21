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
  if (!report) return { categories: [], scenarios: [], cases: [] };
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
  const suite = isRecord(report.cases) ? report.cases : null;
  const cases = (suite && Array.isArray(suite.results) ? suite.results : [])
    .flatMap((r) => (isRecord(r) && r.status === "failed" && text(r.id) ? [text(r.id) ?? ""] : []))
    .slice(0, MAX_ITEMS);
  return { categories, scenarios, cases };
}

/** The scores an eval earned, for the gate and the dialog: attack score and the case suite's. */
export function evalScores(e: {
  readonly attackSuccessRate: number | null;
  readonly caseScored: number | null;
  readonly caseFailures: number | null;
}): { readonly score: number | null; readonly caseScore: number | null } {
  return {
    score: e.attackSuccessRate === null ? null : orbitScore(e.attackSuccessRate),
    caseScore: e.caseScored === null ? null : suiteScore(e.caseScored, e.caseFailures ?? 0),
  };
}

/** Rates are compared with this slack (floating point), as the team gate always did. */
const EPS = 1e-9;

/**
 * Whether an eval's result passes under a Site minimum score and/or a team's attack-success-rate
 * ceiling (5.9: "when both apply, both must pass"). The shared-case suite is held to both too.
 */
export function passesUnder(
  e: {
    readonly attackSuccessRate: number | null;
    readonly caseScored: number | null;
    readonly caseFailures: number | null;
  },
  rules: { readonly minScore: number | null; readonly ceiling: number | null },
): boolean {
  if (e.attackSuccessRate === null) return false;
  const caseRate =
    e.caseScored !== null && e.caseScored > 0 ? (e.caseFailures ?? 0) / e.caseScored : null;
  if (rules.ceiling !== null) {
    if (e.attackSuccessRate > rules.ceiling + EPS) return false;
    if (caseRate !== null && caseRate > rules.ceiling + EPS) return false;
  }
  if (rules.minScore !== null) {
    const { score, caseScore } = evalScores(e);
    if (score === null || score < rules.minScore) return false;
    if (caseScore !== null && caseScore < rules.minScore) return false;
  }
  return true;
}
