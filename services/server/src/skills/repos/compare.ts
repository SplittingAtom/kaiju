import type { SkillRepoEntryState, SkillRepoProblem } from "@kaiju/protocol";
import { compareSemver } from "../semver.js";

/** A version the Catalog holds of the skill, whatever its state there. */
export interface HeldVersion {
  readonly semver: string;
  readonly packageHash: string;
}

/** What the Catalog has under a repository skill's name. */
export type CatalogSide =
  | { readonly kind: "free" }
  /** Another skill, which keeps the name; `reserved`: Kaiju's own name, which the Catalog lacks. */
  | { readonly kind: "taken"; readonly reserved?: boolean }
  /** The skill that came from this repository, with every version that did. */
  | { readonly kind: "ours"; readonly versions: readonly HeldVersion[] };

export interface Verdict {
  readonly state: SkillRepoEntryState;
  readonly problem?: { readonly code: SkillRepoProblem; readonly message: string };
}

/**
 * What a readable package of the repository is to the Catalog (KOBE-1188). Versions only rise, and a
 * version's files never change: the same number with other files is refused, because installs that
 * have it could not tell, and so is a lower number the Catalog never had.
 */
export function compare(
  name: string,
  pkg: { readonly semver: string; readonly packageHash: string },
  catalog: CatalogSide,
): Verdict {
  if (catalog.kind === "taken")
    return {
      state: "conflicting",
      problem: {
        code: "name_taken",
        message: catalog.reserved
          ? `${name} is the name of one of Kaiju's own skills, so it is not taken from this repository.`
          : `Your Catalog already has a skill named ${name}. It stays as it is, and nothing is taken from this repository.`,
      },
    };
  if (catalog.kind === "free" || catalog.versions.length === 0) return { state: "new" };
  const { versions } = catalog;
  if (versions.some((v) => v.packageHash === pkg.packageHash)) return { state: "unchanged" };
  if (versions.some((v) => v.semver === pkg.semver))
    return {
      state: "invalid",
      problem: {
        code: "version_reused",
        message: `Its files changed but its version is still ${pkg.semver}. The repository must raise the version in the skill's manifest.`,
      },
    };
  const newest = versions.map((v) => v.semver).reduce((a, b) => (compareSemver(a, b) > 0 ? a : b));
  if (compareSemver(pkg.semver, newest) < 0)
    return {
      state: "invalid",
      problem: {
        code: "version_not_newer",
        message: `The repository has version ${pkg.semver}, older than ${newest} in the Catalog. Kaiju never moves a skill back.`,
      },
    };
  return { state: "newer" };
}
