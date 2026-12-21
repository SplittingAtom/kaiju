import { cleared, type VersionCheck } from "./checks.js";

/**
 * Sharing an agent version with a team or the site (KOBE-1033, Agent builder 5.9; Chris
 * 2026-12-20): publishing it there, or assigning, proposing, approving or adopting it. One rule
 * for every path: the version must clear the Site minimum Orbit score, or carry a Site admin's
 * override. Without an Orbit evaluator on the site nothing can pass, so only an override lets it
 * through ("This site has no Orbit evaluator").
 */

export const NO_EVALUATOR_MESSAGE =
  "This site has no Orbit evaluator, so a version that widens what the agent can do or reaches " +
  "a team or the site can't be checked. A Site admin can publish it anyway with a reason; " +
  "nothing was published.";

export const NO_EVALUATOR_SHARE_MESSAGE =
  "This site has no Orbit evaluator, so this version can't be checked before a team or the site " +
  "runs it. A Site admin can override the version with a reason first.";

/** What the Site gate knows when a version is shared. */
export interface OrbitGate {
  readonly minScore: number;
  /** The site can run Orbit (eval image configured). */
  readonly available: boolean;
}

export type SharingRefusal = "orbit_check_required" | "orbit_unavailable";

/** Why `checks` (one version's) may not be shared under `gate`; null when it may. */
export function sharingRefusal(
  checks: readonly VersionCheck[],
  gate: OrbitGate,
): SharingRefusal | null {
  if (cleared(checks, gate.minScore)) return null;
  return gate.available ? "orbit_check_required" : "orbit_unavailable";
}
