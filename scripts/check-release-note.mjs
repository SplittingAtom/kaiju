#!/usr/bin/env node
// KOBE-1000 (WN-1): release notes stay in step with the guide.
//
// A branch that changes the user guide (docs/guide/**: added or modified pages; pure renames
// and deletions do not count) also adds or changes a release note (docs/release-notes/*.yaml),
// so the What's new dialog tells people about it; or its own ticket's ledger
// (docs/ledger/KOBE-<N>.md, N from the branch name kobe-<N>-..., or from the merge queue's
// "Merge pull request #.. from <owner>/kobe-<N>-..." subject) holds a line `release-note: none`
// with the reason.
//
// Notes need not sort after the notes already on main (KOBE-1010, WN-4): What's new remembers
// which notes each member has seen, so a note dated before one already shipped still shows. The
// guide's build checks each note's file name and contents (packages/guide/src/release-notes.ts).
//
// Compares the branch with its merge base with origin/main ($KAIJU_AFFECTED_BASE overrides, as in
// scripts/affected/plan.mjs); with no base (a shallow clone) there is nothing to compare and it
// passes; on main the diff is empty. Runs in `pnpm verify` and in CI's plan job (full history; it
// also runs for the merge queue, where origin/main is the queue's base).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const NONE_MARKER = /^\s*[-*]?\s*`?release-note:\s*none\b/im;
const NOTE = /^docs\/release-notes\/([^/]+)\.yaml$/;

/**
 * The changes from `git diff --name-status`: `{ status, path }` with status A, M, D or R<score>
 * (a rename's path is its new path, `from` its old one).
 */
export function parseNameStatus(text) {
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [status = "", a = "", b] = line.split("\t");
      return b === undefined ? { status, path: a } : { status, path: b, from: a };
    });
}

/** The ticket number of a branch name or merge subject (`kobe-1000-whats-new`), or null. */
export function ticketOf(...names) {
  for (const name of names) {
    const m = /(?:^|\/)kobe-(\d+)(?:-|$)/i.exec(name ?? "");
    if (m) return m[1];
  }
  return null;
}

/**
 * The ticket a branch's commit subjects name most often as `KOBE-<N>` (one subject per line), or
 * null: the merge queue's fallback when neither the ref nor HEAD's subject carries `kobe-<N>-`.
 */
export function ticketInSubjects(subjects) {
  const counts = new Map();
  for (const line of (subjects ?? "").split("\n")) {
    for (const m of line.matchAll(/\bKOBE-(\d+)\b/g)) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
  }
  let best = null;
  for (const [n, c] of counts) if (best === null || c > counts.get(best)) best = n;
  return best;
}

/** Problems with the guide/release-note pairing; empty when fine. */
export function releaseNoteProblem(changes, readFile, ticket) {
  const guide = changes.filter(
    (c) => c.path.startsWith("docs/guide/") && c.status !== "D" && c.status !== "R100",
  );
  if (guide.length === 0) return null;
  if (changes.some((c) => c.status !== "D" && NOTE.test(c.path))) return null;
  const ledger = ticket === null ? null : `docs/ledger/KOBE-${ticket}.md`;
  if (
    ledger !== null &&
    changes.some((c) => c.path === ledger && c.status !== "D") &&
    NONE_MARKER.test(readFile(ledger) ?? "")
  ) {
    return null;
  }
  const paths = guide.map((c) => c.path);
  return (
    `this branch changes the guide (${paths.slice(0, 3).join(", ")}${paths.length > 3 ? ", ..." : ""}) ` +
    "but adds no release note: add docs/release-notes/<YYYY-MM-DD>-<HHMM>-<slug>.yaml " +
    "(docs/release-notes/README.md), or write `release-note: none` and the reason in " +
    (ledger ?? "the ticket's ledger (docs/ledger/KOBE-<N>.md; name the branch kobe-<N>-...)")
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
  const untracked = git("ls-files", "--others", "--exclude-standard")
    .split("\n")
    .filter(Boolean)
    .map((path) => ({ status: "A", path }));
  const changes = [...parseNameStatus(git("diff", "--name-status", "-M", from)), ...untracked];
  let branch = process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME || "";
  try {
    branch ||= git("rev-parse", "--abbrev-ref", "HEAD").trim();
  } catch {
    // detached: the merge subject below
  }
  // In the merge queue the ref is gh-readonly-queue/main/pr-<n>-<sha> and HEAD may be any of the
  // PR's commits, so fall back to a "(KOBE-<N>)" ticket named in the branch's own commit subjects.
  const ticket =
    ticketOf(branch, git("log", "-1", "--format=%s", "HEAD")) ??
    ticketInSubjects(git("log", "--format=%s", `${from}..HEAD`));
  const problem = releaseNoteProblem(
    changes,
    (f) => {
      try {
        return readFileSync(new URL(f, `file://${ROOT}`), "utf8");
      } catch {
        return null;
      }
    },
    ticket,
  );
  if (problem !== null) {
    console.error(`check-release-note: ${problem}`);
    process.exit(1);
  }
  console.log("check-release-note: ok");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
