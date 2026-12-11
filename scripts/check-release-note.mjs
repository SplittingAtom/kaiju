#!/usr/bin/env node
// KOBE-1000 (WN-1): a branch that changes the user guide (docs/guide/**) also adds or changes a
// release note (docs/release-notes/*.yaml), so the What's new dialog tells people about it; or a
// ticket ledger the branch changes (docs/ledger/*.md) holds a line `release-note: none` with the
// reason (a typo fix, a page that only moved). Compares the branch with its merge base with
// origin/main ($KAIJU_AFFECTED_BASE overrides, as in scripts/affected/plan.mjs); with no base (a
// shallow clone) there is nothing to compare and it passes; on main the diff is empty. Runs in `pnpm verify`
// and in CI's plan job (full history).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const NONE_MARKER = /^\s*[-*]?\s*`?release-note:\s*none\b/im;

/** The verdict for the changed files: null when fine, else the reason it fails. */
export function releaseNoteProblem(changed, readFile) {
  const guide = changed.filter((f) => f.startsWith("docs/guide/"));
  if (guide.length === 0) return null;
  if (changed.some((f) => /^docs\/release-notes\/[^/]+\.yaml$/.test(f))) return null;
  const ledgers = changed.filter((f) => /^docs\/ledger\/[^/]+\.md$/.test(f));
  if (ledgers.some((f) => NONE_MARKER.test(readFile(f) ?? ""))) return null;
  return (
    `this branch changes the guide (${guide.slice(0, 3).join(", ")}${guide.length > 3 ? ", ..." : ""}) ` +
    "but adds no release note: add docs/release-notes/<YYYY-MM-DD>-<slug>.yaml " +
    "(docs/release-notes/README.md), or write `release-note: none` and the reason in the ticket's ledger"
  );
}

function git(...args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" });
}

function base() {
  if (process.env.KAIJU_AFFECTED_BASE) return process.env.KAIJU_AFFECTED_BASE;
  try {
    return git("merge-base", "origin/main", "HEAD").trim() || null;
  } catch {
    return null;
  }
}

function main() {
  const from = base();
  if (from === null) {
    console.log("check-release-note: no merge base with origin/main; nothing to compare");
    return;
  }
  const changed = [
    ...git("diff", "--name-only", "--no-renames", from).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter(Boolean);
  const problem = releaseNoteProblem(changed, (f) => {
    try {
      return readFileSync(new URL(f, `file://${ROOT}`), "utf8");
    } catch {
      return null;
    }
  });
  if (problem !== null) {
    console.error(`check-release-note: ${problem}`);
    process.exit(1);
  }
  console.log("check-release-note: ok");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
