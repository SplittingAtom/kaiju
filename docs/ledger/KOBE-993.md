# KOBE-993: Skills QuickSetup (Setup mode in Site Settings)

- **Status:** merged (PRs #931, #940)
- **Branch / worktree:** `kobe-993` in `../Kaiju-wt993`
- **Depends on:** none (decisions QS-1..QS-8, Chris 2026-12-11; CLAUDE.md exception approved 2026-12-12)

## Plan

- `packages/db/src/quick-setup.ts`: Setup mode read (`site_settings` key `skills.setup_mode_until`),
  `withQuickSetupTeam()` (scanTeams-style visit: refuses inside a team/user scope, checks Setup
  mode in the same transaction, team id only from `teams` (active, non-Registry), set
  transaction-locally, cleared before return), `quickSetupTeams()`.
- Guards: `quick-setup-callers.test.ts` (only 4 listed files name `withQuickSetupTeam`; the
  QuickSetup module's SQL names no team table beyond `team_skills`, `team_skill_versions`,
  `team_skill_reviews`, `team_skill_installs`, and no user table); allowlist entries in
  `team-setters.test.ts` and `user-setters.test.ts`; CLAUDE.md exception text verbatim.
- Server `services/server/src/skills/quick-setup/` + `routes/site-skill-quick-setup.ts`
  (`/v1/site/skills/quick-setup/{status,teams,columns,preview,apply}`, `site.skills.catalog.manage`);
  Site settings `skillsSetupMode` / `skillsSetupModeUntil`.
- Reuse: tx variants of `installCatalogSkill`, `uninstallCatalogSkill`, `setTeamSkillAccess`,
  `decideReview`, `uploadSkillVersion` (+ `SkillStore.putPackage(..., { tx })`), `deprecateSkill`.
- Web (grid, Setup mode form, banner, Skills page link), guide, release note.

## Decisions

- **Catalog placement = publisher `site`** (as a Site console draft, KOBE-495): approved without a
  Registry review, the admin the submitter (DB check `registry_versions_site_publisher`). A
  maintainer submission + approval by the same admin is refused by the DB's separation-of-duties
  guard on multi-admin Sites; `site` is the Registry path made for Site admins. New names only;
  an existing catalog name is refused (`already_there`: use Promote to Site).
- **Generated manifest (QS-4):** version 1.0.0 becomes the catalog version's semver (a manifest's
  version must equal its version's semver); runtime zip unchanged.
- **Removes:** Catalog → deprecate the skill; Team → uninstall an install / archive a team skill
  (`archived_at`, access back to Available); **Mine is never removed** (personal versions are
  immutable and have no archive): × not offered, a move out of Mine is a copy.
- **Team placement of Mine:** copy as a new team skill version, approved by the Save
  (`decideReviewIn`, Caution acknowledged with the stored row's digest), access per tile (default
  On by default; team skills always run the newest approved version).
- **Catalog → Team:** install at the newest approved version, pin mode `latest`.
- **Setup mode expiry:** stored end time; reads treat a past end as off; the first read after it
  deletes the row and audits `quick_setup.mode_changed {expired: true}` (system actor) once.
- Audit: `quick_setup.mode_changed` (site), `quick_setup.change` (any: in the Workspace touched).
  New audit category `quick_setup` (web filter list updated).
- Eval/scorecard submission rules are not applied to QuickSetup Catalog placements (QS-3: the Save
  is the Registry approval); the scan still gates (Block refused, Caution acknowledged).

## Review round 1 (2026-12-12)

- Chris: Mine is copy-only (no ×); Catalog name clash stays refused ("A Catalog skill named X
  already exists."); exception extended (team_members read-only ids/roles, member_skill_enablements,
  team_skill_requests, team_skill_optouts, team_skill_blocks) in CLAUDE.md.
- HIGH: `quick-setup-tables.db.test.ts` logs every statement QuickSetup sends (helpers and Drizzle
  included) on its own pool and fails on any team/user table off the list; team_members only
  read, no column beyond user_id/role/team_id.
- M1: changes outside a Workspace re-check Setup mode in their own transaction; a batch stops at
  the first `setup_mode_off`. M2: `requireSkillsSetupMode()` holds the row FOR SHARE per act.
- LOW: `skills-setup-mode-expiry` job (every minute); web: Deprecated badge + confirm, failed
  changes stay staged, `partly_done` keeps only the removal, results in a live region.

## Open questions (for Chris or the coordinator)

- None (answered 2026-12-12).

## Evidence (acceptance criteria → test or command output)

- Setup mode, roles, 7-day expiry (audited once, system), all routes refuse while off:
  `services/server/src/skills/quick-setup/quick-setup.db.test.ts`.
- Non-member Workspace columns, copy Mine → Team approved + On by default, publish with generated
  manifest (edited license) as `site`, install tracking latest, move Team → Mine (copy + archive),
  uninstall, Caution ack / Block refusal, per-Workspace audits: same file (8 tests pass).
- `withQuickSetupTeam` rules: `packages/db/src/quick-setup.db.test.ts` (5 pass).
- Guard: `packages/db/src/quick-setup-callers.test.ts`; setters guards pass.
- Pure parts: `services/server/src/skills/quick-setup/quick-setup.test.ts`.
- Web: QuickSetup page test with axe; staging, API, form, banner, Skills page tests.
- Docs: `docs/guide/agents/skills.md#quicksetup-setup-mode`, `docs/guide/admin/site-admin.md`;
  release note `docs/release-notes/2026-12-12-1410-skills-quicksetup.yaml` (admin).
- Not done here: browser spec on gate1 (needs a deploy).

## QuickSetup gate1 spec (2026-12-13)

- Added e2e/browser/tests/skills-quick-setup.spec.ts; it found that /me/skills/:id redirected /me/skills/quick-setup to the Mine tab. Fixed in lib/skills/redirects.ts with a test.
- release-note: none (bug fix in an unreleased link and a test).
