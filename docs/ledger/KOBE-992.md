# KOBE-992: Workspace admins can delete (retire) a Workspace skill, audited

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #958)
- **Branch / worktree:** `kobe-992` in `../Kobe-wt992`
- **Depends on:** KOBE-996 (archive/rename), KOBE-997/999 (list-first rows)

## Plan

1. Migration 0295: `team_skills.deleted_at`; the per-team name uniqueness becomes a partial unique
   index over live skills (`deleted_at IS NULL`); check: deleted implies archived.
2. Server: `skills/team-skill-delete.ts` (preview, delete, list deleted, restore), routes
   `GET /v1/skills/:id/delete-preview`, `DELETE /v1/skills/:id`, `GET /v1/skills/deleted`,
   `POST /v1/skills/deleted/:id/restore` (Workspace admins, `team.skills.review`).
3. Deleted skills left out of: the store's list/by-id/by-name/count, reach, the lifecycle actions,
   rename's name check, the resolver's team-skill input, review resolution by name
   (`teamSkillStates`, `freezePicks`), frozen versions (`frozenStates` → `not_approved`), the Skill
   review queue and its admin-attention count (`skills/deleted.ts`).
4. Web: trash icon per row (red, confirm) on Workspace admin → Skills, **Delete skill** on the
   skill page, **Recently deleted** section with Restore (icon row action).
5. Audit `skill.team.deleted`, `skill.team.restored`; guide, release note, tests.

## Decisions

- **Delete vs Archive: two distinct states, Delete built on Archive.** Archive (KOBE-996) already
  means "hidden from new use, name kept among team skills, members' choices and access kept for
  Unarchive, frozen agents keep their pinned versions". Delete needs the opposite on each point
  (name free for a new team skill, choices and access dropped, frozen versions stop loading), so
  it cannot reuse `archived_at` alone. A deleted skill is always also archived (DB check), so every
  reader that already skips archived skills skips deleted ones with no change; only readers that
  include archived skills (names, lists for admins, review rows by name, frozen versions) got the
  `deleted_at` filter.
- **Restore comes back archived**, not in use: the members' choices and the On by default /
  Required access were dropped, so nothing should start loading by surprise; Unarchive puts it
  back (as Available). Restoring re-takes the name, refused while a live team skill or an
  installed Catalog skill holds it (DS-1; the row says why and Restore is unavailable).
- **DS-2 by age, no sweep:** Restore and the Recently deleted list read `deleted_at > now() - 30
days`; after that the row simply stays deleted for good (versions kept). Nothing to schedule.
- **Audit names** follow the existing `skill.team.*` family: `skill.team.deleted` /
  `skill.team.restored` (the ticket's `skill_deleted` / `skill_restored`).
- **"Installs/enablements/required/offers"**: a team skill has no `team_skill_installs` rows (those
  are Catalog skills); Delete removes its `member_skill_enablements` rows and resets `access` to
  Available and `offer_to_all` to false. Agent files that name it are the authors'; runs then get
  nothing by that name, or the new skill that takes it.
- **Promotion open** = a pending `skill_promotion_requests` row of the skill, or a
  `registry_versions` row from it in `submitted`, `in_review` or `changes_requested`. Checked after
  the names lock. Approved promotions do not block (the Catalog skill is independent).
- **Name freed → Default installs**, exactly as Archive (shared `lockForFreeing` /
  `addFreedDefault`); a skill already archived freed its name then, so no second install.
- **QuickSetup**: its Team column already lists only unarchived team skills, and its removal
  archives; a deleted skill is archived, so it never appears and QuickSetup cannot touch it.
- **Drafts** forked from a deleted skill stay; saving one looks the name up among live skills, so
  it starts a new skill (store `findBySlug` skips deleted).
- **For-agents guide pages**: no change; agents cannot delete skills, and runs simply stop getting
  the skill (already described for names that resolve to nothing).

## Open questions (for Chris or the coordinator)

- None blocking.

## Evidence (acceptance criteria → test or command output)

- DB: `services/server/src/skills/team-skill-delete.db.test.ts` (8 tests: admins only; preview;
  delete effects incl. runs + frozen; DS-1 name reuse + restore refusal; two deleted share a name;
  promotion open (team queue and Registry); 30-day expiry; team scoping), with
  `team-skill-lifecycle.db.test.ts`: 14 passed.
- Neighbouring DB suites (skills, skill-review, skill-use, runs-resolver, quick-setup,
  skill-freeze, skill-store, skill-promotion, admin-attention): 10 files, 125 passed.
- Web: `apps/web/components/admin/skill-delete.test.tsx` (6) + `skill-admin-pages.test.tsx`.
- Browser: `e2e/browser/tests/delete-workspace-skill.spec.ts` (run on gate1 after deploy).
- Route inventory snapshot and OpenAPI catalog updated; `node scripts/check-release-note.mjs` ok.

## Review (one round, Sonnet)

- HIGH: none. MEDIUM fixed: a promotion request or Registry submission could interleave with a
  Delete; both now take the team skill row `FOR SHARE` and refuse a deleted one
  (`lockLiveTeamSkill` in `skills/deleted.ts`, used by `registry/promote.ts`).
- LOWs left as follow-ups (PR body): rescan/late-scan notices and eval starts by id don't skip
  deleted skills; review decide by version id isn't refused for a deleted skill (it can't load
  anyway); Delete and Restore share one status line on the Skills page. Doc LOW (Default installs
  only when the skill was in use) fixed.
