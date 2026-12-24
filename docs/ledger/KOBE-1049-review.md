# KOBE-1049 review lane: parts 1 (code review) and 4 (areas for improvement)

- **Status:** in review. Parts 2 (dead code) and 3 (benchmarks) run in their own lanes.
- **Branch / worktree:** `kobe-1049-review` in `../Kobe-wt1049-review`
- **Report:** `docs/reviews/code-review-2027-01.md`. It holds 0 CRITICAL, 1 HIGH, 1 MEDIUM and 11
  LOW findings, plus 9 ranked improvements and the proposed tickets, which are not filed.

## Fixes in this PR

- **CR-1 (HIGH):** Workspace deletion halted when two or more break-glass grants were active. The
  settlement batch now reads the team admins once (`break-glass/outbox.ts`,
  `workspace-deletion/settlement.ts`). There is a new database test in
  `settlement-verify.db.test.ts`, which fails without the fix.
- **Flake fix (merge queue drop, 2026-12-22):** `file-share.db.test.ts` "refuses a call policy
  did not allow" read the refusal audits after a fixed 300 ms sleep. It now waits on every
  replica's `background.idle()`, as PR #997 did. `skill-draft-tool.db.test.ts` had the same sleep
  and gets the same fix.

## Docs and release notes

- **Release note:** `docs/release-notes/2026-12-23-0749-deletion-several-break-glass.yaml`
  (audience: admin). CR-1 is visible to Site admins: a deletion that used to stop now finishes.
- **Guide:** no change. The guide already describes deletion revoking break-glass grants, and the
  fix makes the code do what the guide says.

## Notes

- `pnpm verify` on 2026-12-23: lint, typecheck and unit tests passed. The database tasks timed out
  in hooks while the shared dev Postgres was under load, and different files failed on each of two
  runs (`lane`, `audit-upgrade`, `kaiju-builtin-rename-upgrade`); each passed when run alone.
- The full server DB suite: 4492 of 4493 passed. The one failure is
  `workspace-state-jobs.db.test.ts`, a pre-existing flake unrelated to this branch that passed
  alone twice; it is listed in the report as I-1b.

- Hadron was not touched. Tickets and the questions for Chris are listed in the report.
