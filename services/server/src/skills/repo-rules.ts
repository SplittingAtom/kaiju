import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { scanSkillBundle } from "@kaiju/skill-scanner";
import { unzipSync } from "fflate";
import { readKaijuPackage, type KaijuPackage } from "./kaiju-packages.js";
import { compareSemver } from "./semver.js";

/**
 * The rules a Skills Repo's `skills/` directory is held to before its changes are merged
 * (KOBE-1187): each directory is a package Kaiju would accept and publish (limits, paths, SKILL.md,
 * manifest, no Block scan), and changed files come with a raised version, because an install refuses
 * new bytes under a version it has. Kaiju's own repo (KaijuSiteSkills) runs them on every pull
 * request through `src/cli/check-skills-repo.ts`.
 */
export interface RepoCheck {
  /** One line per skill: what the pull request does to it. */
  readonly skills: readonly string[];
  /** Scanner findings that do not block; a reviewer reads them. */
  readonly notes: readonly string[];
  readonly problems: readonly string[];
}

/** Files a local run of a skill's scripts or an editor leaves behind. */
const LITTER = /(^|\/)(__pycache__|node_modules|\.DS_Store)(\/|$)|\.pyc$/;

interface Loaded {
  readonly packages: ReadonlyMap<string, KaijuPackage>;
  readonly problems: readonly string[];
}

async function loadSkills(dir: string): Promise<Loaded> {
  const packages = new Map<string, KaijuPackage>();
  const problems: string[] = [];
  for (const name of (await readdir(dir)).sort()) {
    if (!(await lstat(path.join(dir, name))).isDirectory()) {
      problems.push(`${name}: only skill directories belong in skills/`);
      continue;
    }
    try {
      packages.set(name, await readKaijuPackage(dir, name));
    } catch (err) {
      problems.push(
        err instanceof Error ? err.message.replace(/^.*package set: /, "") : String(err),
      );
    }
  }
  return { packages, problems };
}

/** What happened to a skill since `base`, or the version rule it breaks. */
function change(p: KaijuPackage, base: KaijuPackage | undefined): { text: string; ok: boolean } {
  const at = `${p.name} ${p.semver}`;
  if (!base) return { text: `${at}: new`, ok: true };
  if (base.bundle.packageHash === p.bundle.packageHash)
    return { text: `${at}: unchanged`, ok: true };
  if (compareSemver(p.semver, base.semver) > 0)
    return { text: `${p.name} ${base.semver} to ${p.semver}: changed`, ok: true };
  return {
    text: `${p.name}: its files changed, so its version must be above ${base.semver} (it is ${p.semver})`,
    ok: false,
  };
}

/** Checks `dir` (a `skills/` directory), and what changed since `baseDir` when there is one. */
export async function checkSkillsRepo(dir: string, baseDir?: string): Promise<RepoCheck> {
  const now = await loadSkills(dir);
  // A base that breaks a rule is what the pull request may be fixing: its broken skills are skipped.
  const base = baseDir === undefined ? undefined : await loadSkills(baseDir);
  const skills: string[] = [];
  const notes: string[] = [];
  const problems = [...now.problems];
  if (now.packages.size === 0 && problems.length === 0) problems.push("there are no skills");
  for (const p of now.packages.values()) {
    const files = Object.entries(unzipSync(p.bundle.packageZip ?? p.bundle.zip));
    for (const [file] of files.filter(([f]) => LITTER.test(f)))
      problems.push(`${p.name}: ${file} does not belong in a skill, delete it`);
    const scan = scanSkillBundle(files.map(([at, bytes]) => ({ path: at, bytes })));
    for (const f of scan.findings) {
      const line = `${p.name}: ${f.file}${f.line ? `:${f.line}` : ""} ${f.category}:${f.rule}`;
      if (scan.verdict !== "block") notes.push(line);
      else problems.push(`${line} (Kaiju's scanner blocks this skill)`);
    }
    const changed = change(p, base?.packages.get(p.name));
    (changed.ok ? skills : problems).push(changed.text);
  }
  const kept = new Set(await readdir(dir));
  for (const old of base?.packages.keys() ?? [])
    if (!kept.has(old)) skills.push(`${old}: removed (installs that have it keep it)`);
  return { skills, notes, problems };
}
