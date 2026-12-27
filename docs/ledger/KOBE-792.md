# KOBE-792: DW-5: Deletion plan registry and guard migration

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #756); earlier: in review (branch committed, not pushed)
- **Branch / worktree:** `group-158-dw-5-plan` in `../Kobe-g158`, stacked on DW-1
  (`group-157-dw-1-state`, KOBE-788)
- **Depends on:** DW-1 (`teams.state`, guard 0266). Spec `docs/specs/delete-workspace.md` §5.7, D8, D9.

## Plan

1. Migration commit: 0267 `kobe_team_deleting(team)` and the guard split; guard DB tests with the
   probe cases; catalog pins and one server test updated for the new trigger names.
2. Feature commit: `packages/db/src/deletion-plan.ts`, its unit coverage test and FK-order DB test.

## Decisions

- **No new setting.** The spec's flag is a function over `teams.state = 'deleting'`, which only the
  `teams` guard (DW-1) can set, after approval, grace and the hold check. So there is no GUC that
  code could set, nothing for a `team-setters`-style repo guard to watch, and no new exception to
  the team-setting rule. The DB test pins instead that only the five `_delete` triggers' WHEN
  clauses call `kobe_team_deleting` and that no function body (KH001 guards, audit-log guard) does.
- **`kobe_team_deleting(team uuid)`:** SQL, STABLE, SECURITY INVOKER, `search_path` pinned,
  reads only the site-wide `teams` row. Name from the spec. It has the `kobe_` prefix like the
  guard functions it gates, so it has its own entry in `scripts/rename/allowlist.txt`, with the reason.
- **Guards split, functions untouched.** For `run_usage`, `model_spend_daily`,
  `team_agent_versions`, `team_skill_versions` and `semantic_memory_item_versions` the existing
  trigger keeps its name and function for UPDATE (and INSERT on `model_spend_daily`). A new
  `<name>_delete` trigger runs the same function on DELETE with
  `WHEN (NOT kobe_team_deleting(OLD.team_id))`. Why not rewrite the functions: they are shared
  with site-wide version tables, which have no `team_id`; and `kobe_run_usage_append_only` names
  `kobe.run_usage_retention`, which only migration 0239 may name (CLAUDE.md, KOBE-741). UPDATE is
  refused exactly as before, because that trigger did not change.
- **Not relaxed, on purpose (differs from the spec's list):** `skill_drafts_keep_deleted`,
  `skill_draft_files_keep_deleted`, `agent_eval_cases_keep_held`, `skill_eval_runs_keep_held`,
  `skill_eval_results_keep_held` and `answer_feedback_keep_cleared` never refuse a DELETE. They
  only keep a copy, or skip the row, while a legal hold covers it. With no hold they already let
  the job through. Under a hold, keeping what is left is what D10 asks for, and the job halts.
  Relaxing them would only remove the hold protection. The run-record prune guard passes in plan
  order: run records go with their runs while their versions still exist.
- **Plan registry** (`deletion-plan.ts`): `DELETION_PLAN: Record<TeamTable, TablePlan>` (so a
  missing table fails to compile, like `PROBE_FIXTURES`). There are three kinds: `batch-delete`,
  `custom` (threads purge, projects with object keys, agents with their versions,
  `retention_blob_deletions` drain) and `purged-by` (`via: "cascade" | "statement"`). Other parts:
  `DELETION_STEPS` (the 11 table steps), `deletionSequence()`, `deletionRoot()`,
  `deletionPosition()`, `SAME_STATEMENT_EDGES` (NO ACTION keys inside one purge, each with a
  reason), and `SITE_REFERENCE_PLAN`, a disposition for every `TEAM_REFERENCING_SITE_WIDE` table
  (keep, delete, clear or settle, with the step).
- **Order change from the spec's §5.7 list:** the files, artifacts and file memory step runs
  **before** the threads. Reason: `files.run_id` and `artifact_versions.run_id` reference runs
  with NO ACTION, and `memory_docs.project_id` references projects with RESTRICT. The FK test
  fails on the spec's order.
- **Spec correction:** `team_agent_versions` is not removed by a cascade. `team_agents.current_version`
  and `team_agent_versions.agent_id` point at each other with NO ACTION, so the agents step deletes
  an agent and its versions in one statement (`custom` with `deletes`). The same holds for
  `team_skill_versions` → `team_skills` (NO ACTION): the versions are deleted first.
- **Batching notes for DW-6** (`selfReference` on the entry; the test requires them):
  `runs.retry_of_run_id`, `thread_entries.parent_id` (both stay inside one thread) and
  `semantic_memory_items.superseded_by`. For the last one the step must delete a batch's
  successors together with it, or clear the pointer first.
- **Members cascade:** `tool_rules`, `member_skill_enablements`, `team_skill_requests`,
  `memory_stewards` and `memory_reminders` cascade from `team_members`. Deleting members in the
  memberships step therefore already removes the members' rows; the later steps delete the rest.

## Docs (guide)

None. Nothing a member, admin or in-sandbox agent sees or can do changes. The registry has no
caller until DW-6, and the guard change only acts on a Workspace in `deleting`, which nothing can
reach before DW-3/DW-6. The §5.17 docs land with DW-10.

## Open questions (for Chris or the coordinator)

- Coordinator, 2026-11-28: the hold-copy guards stay as they are (a deviation from the §5.7 text,
  for the reason under Decisions). Files before threads is accepted; the FK-order test is the proof.
- **CLAUDE.md exception recorded:** user-approved 2026-11-29, written by the coordinator in
  commit 8947663c7 on this branch (the `run_usage` bullet and the immutable guards).
- **Review Lows folded in (2026-11-29):** the "no other caller" test also fails on a function that
  mentions `deleting` anywhere (so also a dynamic-SQL name built around it; allowlist: `teams_deletion_guard`,
  `kobe_team_deleting`), and on a trigger WHEN or a policy comparing to `'deleting'`. Limits: it is
  a text scan, so `deleting` itself split up, or the state compared through a variable, gets
  past it; review must catch those. The FK-order test also refuses a SET NULL/DEFAULT that sets a
  NOT NULL column. `docs/agent-versions.md` names both team-agent version triggers.

## Evidence (acceptance criteria → test or command output)

- ac-1: `packages/db/src/deletion-plan.test.ts` "deletion plan coverage". It checks that the keys
  equal `TEAM_TABLES` (the git tables included), plus the shape and sequence checks. A missing
  table also fails `tsc`.
- ac-2: `packages/db/src/deletion-plan.db.test.ts` "FK order", using the graph from
  `pg_constraint`. A parent may go before a child only on CASCADE or SET NULL keys, or on a listed
  same-statement edge. `purged-by` must be a NOT NULL cascade path. Self-references must be
  acknowledged. Also: site-wide references must be planned, and hold-copy triggers must not write
  into a table that is already emptied. Then the plan is run as the app role on a Workspace seeded
  with every probe fixture: every team table ends empty, and the other team is unchanged.
  Mutation-checked: memory_docs after projects, files after threads, a broken purged-by and a
  history table before its source each fail.
- ac-3: `packages/db/src/team-deleting-guards.db.test.ts`. Per guarded table: DELETE is refused
  while active and while pending, UPDATE is refused while deleting, DELETE is allowed while
  deleting. The catalog checks only the `_delete` triggers are gated and no function body names
  the function. KH001 still refuses during deleting. `audit_log` DELETE is still refused.
- ac-4: same file, "lets nothing through for another Workspace's rows (probe)" per guarded
  table. DW-1's probe case "a Workspace in deletion" (every team table, team C deleting) now runs
  with the relaxed guards too.
- `pnpm --filter @kaiju/db test:db`: see the final report. `node scripts/rename/guard.mjs`: ok.
