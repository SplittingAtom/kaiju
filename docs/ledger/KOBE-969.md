# KOBE-969: drop the unused column skill_drafts.agent_told_rev

- **Status:** in review (PR TBD)
- **Branch / worktree:** `kobe-969-904-cleanup` in `../Kobe-wt969` (with KOBE-904)

## Done

- No server, web or db code reads or writes `skill_drafts.agent_told_rev` (grep for
  `agent_told_rev` / `agentToldRev` over `apps`, `services`, `packages`: only the schema field and
  two comments). KOBE-963 (PR #907) moved the agent-told mark to `skill_draft_thread_told`.
- Removed `agentToldRev` from `packages/db/src/schema/skill-drafts.ts`; generated migration
  `0323_drop_skill_drafts_agent_told_rev.sql` (`ALTER TABLE "skill_drafts" DROP COLUMN
  "agent_told_rev"`) and its snapshot. No RLS change (column only).
- Test first: `packages/db/src/schema/skill-drafts.test.ts` (failed before the schema change).
- Comments in `skill-draft-thread-told.ts` and `skills/drafts/agent-tools/changes.ts` say the
  column was dropped.

## Verification

- `db:check` clean; db tests `probe`, `user-probe`, `skill-drafts`, `skill-draft-revisions`,
  `skill-drafts-synced-rev-upgrade` (1521 tests) green against the dev Postgres.

## Docs

- release-note: none. Nothing a member, admin or agent sees changes: an unused column goes.
  No guide change for the same reason.
