# KOBE-799 — DW-12: delete-workspace gate

Gate for the delete-workspace lane (DW-1..DW-11, spec `docs/specs/delete-workspace.md`). Main at
gate time: KOBE-822 and the dependency lane on top of DW-11 (#767); the test install ran
`local-9fd429729abc` (deployed 2026-11-30, database dump taken first).

## The gate deletion (2026-11-30, test install)

A fresh Workspace "DW-12 gate" (`dw12-gate`) was created for the gate and used the way a team
would: four conversations with real model runs (one writing and running Python in the sandbox, one
mounted on a project, one by a second member with an upload, one with a published team agent), a
project with two files and two commits, chat and workspace uploads, three memory entries and two
memory files, a paused schedule, a team skill, a connector enablement and a member's connector
grant. Before deletion it had rows in 47 team tables (4 threads, 110 run events, 19 usage rows),
a team namespace with 3 sandboxes and 3 bound 10 GiB volumes, and 11 stored objects.

Rule in force: `two_admins` (the `owner_only` rule was exercised on 2026-11-29 by the DW-11 spec).

| Step                         | Time (UTC) | By                                                                                            |
| ---------------------------- | ---------- | --------------------------------------------------------------------------------------------- |
| Request                      | 07:27      | owner (Site admin)                                                                            |
| Approve                      | 13:39:30   | Chris (second Site admin), grace shortened to 3 minutes for the gate and reset after approval |
| Deletion starts (`deleting`) | 13:42:30   | job                                                                                           |
| `deleted`                    | 13:45:11   | job                                                                                           |

## §8 checks

| #   | Check                                       | Result           | Evidence                                                                                                                                                                                                                                                                                                                                          |
| --- | ------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Every kind of data removed                  | pass             | 0 rows for the team in all 47 tables apart from the kept `audit_log`; `run_usage` 19 → 0 and `model_spend_daily` 2 → 0 under D9 (Site daily spend kept); namespace, PVCs, sandboxes, PVs and Longhorn volumes gone; both object prefixes empty (11 → 0); gateway team and keys gone, member's connector grant gone; schedule gone and never fired |
| 2   | Other Workspaces unchanged                  | pass             | Team1, stock-analysis and e2e-deletion-probe: row counts, namespaces and gateway entries intact (current counts and namespace ages; no before-counts were taken)                                                                                                                                                                                  |
| 3   | Second Site admin approves under rule 1     | pass             | audit: `requested` by the owner, `approved` by Chris                                                                                                                                                                                                                                                                                              |
| 4   | Legal holds block                           | covered by tests | `workspace-deletion.db.test.ts` ("a hold during the grace period blocks the move to deleting…"), `deletion-job.db.test.ts` ("halts on a hold approved mid-deletion…")                                                                                                                                                                             |
| 5   | Last Workspace / Registry refused           | covered by tests | `workspace-deletion.db.test.ts` (Registry guard, last Workspace)                                                                                                                                                                                                                                                                                  |
| 6   | Cancel during grace restores                | covered          | DW-11 browser spec (`workspace-deletion-full.spec.ts`, passed 2026-11-29); members' cancel notice is KOBE-862                                                                                                                                                                                                                                     |
| 7   | Leader killed mid-step resumes              | covered by tests | `deletion-job.db.test.ts` ("resumes from deletion_progress after a stop and a leader killed mid-step"), e2e step 38                                                                                                                                                                                                                               |
| 8   | Plan coverage test                          | covered by tests | `packages/db/src/deletion-plan.test.ts` ("deletion plan coverage", KOBE-792)                                                                                                                                                                                                                                                                      |
| 9   | Audit verifies and holds every §5.12 event  | pass             | every expected event present; chain verified over 9,475 rows                                                                                                                                                                                                                                                                                      |
| 10  | Members stay active                         | pass             | owner and the second member active, no memberships left                                                                                                                                                                                                                                                                                           |
| 11  | Catalog skills and decided proposals remain | not exercised    | none were published from this Workspace; covered by `settlement-verify.db.test.ts`                                                                                                                                                                                                                                                                |
| 12  | Guide pages                                 | pass             | DW-10 (#766)                                                                                                                                                                                                                                                                                                                                      |

Tombstone: state `deleted`, slug freed (`deleted-<20 hex>`), summary 241 rows and 11 objects. Its
`bytes` (883) counts user files (`files` and `project_files` sizes) by design, not every stored
object (memory files and the skill object add up to the 1,776 bytes the prefixes held).

Not exercised: a git connection (the test install has no git token for a real organization).

## Licences

- multidict 6.9.1 in the orbit-eval and skill-scan images: approved by Chris (this branch).
- Pending for the gate review: reportlab's fonts with "All Rights Reserved" notices (Monotype
  Arial and Times New Roman outlines and metrics, Adobe metrics), row `reportlab-monotype-afm`
  from KOBE-867. `pnpm license:gate` fails until Chris decides; if not approved, the sandbox image
  deletes those files (nothing in Kaiju selects those fonts).

## Docs

No guide change in this ticket: the lane's guide pages landed with DW-10; this ledger records the
gate.
