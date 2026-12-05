# KOBE-893: Smart Starters SS-A: data and settings

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-893-smart-starters-data` in `../Kaiju-wt893`
- **Depends on:** none. SS-B (KOBE-894) writes the rows, SS-C (KOBE-895) serves chips, SS-D
  (KOBE-896) adds the controls and the guide.

## Plan

Spec doc `docs/specs/smart-starters.md` (SS1–SS3 by Chris, coordinator defaults SSD1–SSD9), then
SS-A only: settings with API and audit, three team tables with forced RLS, probe fixtures,
retention step, Workspace deletion plan. No job, no chips, no UI.

## Decisions

- **Tables** (conversations area, `tenancy/conversations.ts`), migrations `0274_smart_starters`
  (generated) and `0275_smart_starters_rls` (custom: ENABLE + FORCE RLS, canonical
  `team_isolation` policy on `kobe.team_id`; no break-glass policy, nothing here is content):
  - `smart_starters`: `origin` generated (`member_count >= 3`, `generated_at`, no author) or admin
    (author, always pinned, no count); `label` <= 80, `prompt` <= 500; `hidden_at`/`hidden_by`
    paired. CHECKs enforce SS1's 3-member floor in the database.
  - `smart_starter_resources`: kind project / project_file / connector (+ `item`); typed refs
    checked per kind; project key `(team_id, project_id)` cascade (another team's project is
    refused by the key), connector cascade; `member_count >= 3` (SSD9), `use_count >= member_count`;
    one row per resource (UNIQUE NULLS NOT DISTINCT).
  - `smart_starter_opt_outs`: `(team_id, user_id)`, key to `team_members` cascade (opt-out goes
    with the membership; offboarding needs no extra step).
  - No member is stored on generated rows (privacy §4).
- **Settings:** Site `site_settings['smart_starters.allowed']` (missing = allowed, SSD7) as
  `smartStartersAllowed` in `/v1/site/settings`, audited `site.settings.updated`
  (`smart_starters_allowed`). Workspace `teams.settings.smart_starters_enabled` (missing = off),
  `GET/PUT /v1/team/smart-starters` (`team.read` / `team.models.manage`, as follow-ups: the
  feature spends the Workspace model budget); enabling refused 409 `smart_starters_not_allowed`
  while the Site forbids it; turning off deletes generated starters and resource rows (SSD8),
  admin starters stay. Member `GET/PUT /v1/team/smart-starters/opt-out` (own row only, the body
  cannot name a user: strict zod schema).
- **Audit:** `team.smart_starters_changed` (`enabled`, `deletedStarters?`, `deletedResources?`),
  `team.smart_starters_opt_out_changed` (`optedOut`), `retention.smart_starters_purged`
  (`starters`, `resources`). In the `team` category (no new filter category, so the web's
  category list is unchanged). Site audit view shows the new count keys (`site-view.ts`).
- **Retention:** nightly step `smart_starters` (`retention/smart-starters.ts`): generated starters
  and resource rows not refreshed for 30 days, batches of 500, counts audited. No legal-hold
  check: rows hold no member and no conversation content (the conversations stay held).
- **Workspace deletion:** `smart_starters` and `smart_starter_resources` batch-deleted in the
  settings step (9, 10); `smart_starter_opt_outs` purged by `team_members` (cascade).
- **OpenAPI:** the four team routes in `openapi/catalog/team.ts` + details; `SiteSettings` gains
  `smartStartersAllowed`. Route inventory snapshot regenerated.

## Guide (docs/guide)

No guide page in SS-A: nothing a member, admin or in-sandbox agent sees or can do changes in the
app yet. The switches exist only as API calls, the job (SS-B) does not exist, so turning the
switch on has no effect, and there is no UI. SS-D (KOBE-896) adds the member and admin pages,
the site-admin row for the Site setting and whats-new together with the controls. The API is
documented in the OpenAPI document (catalog entries) and the audit events in
`docs/audit-log.md` (generated).

## Open questions (for Chris or the coordinator)

- SSD1–SSD9 are coordinator defaults, marked as such in the spec.
- Permission for the Workspace switch: reused `team.models.manage` (follow-ups precedent) rather
  than a new `team.smart_starters.manage`.

## Evidence (acceptance criteria → test or command output)

- ac-1: `services/server/src/routes/smart-starters.db.test.ts` (Site default, Site-admin only,
  409 while forbidden, Workspace admin only, audited once per change, off deletes generated rows,
  opt-out own row only, 401 signed out).
- ac-2: `packages/db/src/smart-starters.db.test.ts` (constraints, project key across teams,
  membership cascade, RLS from another team); probe suite and catalog checks in the full
  `@kaiju/db` DB run.
- ac-3: `services/server/src/retention/smart-starters.db.test.ts`;
  `packages/db/src/deletion-plan.db.test.ts` (plan on a Workspace seeded with every fixture).
- ac-4: Opus security review: coordinator.
