# KOBE-995: Skill review refusals show at the button; Re-run evals explained up front

- **Status:** in review (PR #941)
- **Branch / worktree:** `kobe-995` in `../Kaiju-wt995`
- **Depends on:** none

## Plan

- Server: `rerunBlocked` on the review detail (duties, Registry team, membership, a default
  model there); re-runs refuse `registry_no_model` the same way (`rerun.ts`).
- Server: creating the Registry team enables the Site judge and an optional `defaultModelAlias`
  (the team default; else the judge); a later Site judge change enables it there too
  (`registry-models.ts`, `settings.ts`); audited as `models.team.changed`.
- Web: `usePlacedMutation` + `PlacedStatus` (`components/admin/placed-mutation.tsx`): each
  refusal shows beside its button (Claim, Acknowledge, Re-run evals, Decision) and takes focus.
  Re-run evals is disabled with the reason (`aria-describedby`); Site admins get a link to
  Site roles → Skill reviewers (`#skill-reviewers`). The Skill Registry page tells the admin
  that other reviewers need the grant, and its create form takes the default model.

## Decisions

- Chris 2026-12-12 named a "Site default chat model"; Kaiju has no such setting (team defaults
  only, and team models are per-team under RLS). Interpreted as a **Default model** the Site admin
  types in the create form (catalog alias, validated, 422 `unknown_alias`); left empty, the Site
  judge becomes the team default. Nothing is ever disabled in the Registry team by Kaiju.
- Docs: `docs/guide/admin/site-admin.md#the-skill-registry-and-its-reviews` (new section);
  release note `2026-12-14-1910-registry-rerun-reasons.yaml` (admin).

- Review (coordinator, 2026-12-14): the up-front check mirrors the start: the suite's own model
  when enabled, else the default (`runModelFor`); a judged suite needs the Site judge enabled in
  the Registry team (`site_judge_unavailable`, read from the package). The default model alias is
  checked inside the create transaction (FOR SHARE); gone: 422, nothing created. Chris approved
  the optional Default model field (empty means the judge). `setTeamModel` is not reused: it opens
  its own `withTeam`, which can't nest in the creating transaction.

## Open questions (for Chris or the coordinator)

- None (Default model field approved by Chris 2026-12-14).

## Evidence (acceptance criteria → test or command output)

- `services/server/src/skills/registry/skill-registry-rerun-ready.db.test.ts` (4 passed);
  `skill-registry-rerun` and `skill-registry-settings` db tests still pass.
- `apps/web/components/admin/skill-review-console.test.tsx` (4 new) and
  `skill-registry-page.test.tsx` (create form, grant hint).
