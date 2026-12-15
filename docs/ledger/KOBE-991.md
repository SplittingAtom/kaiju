# KOBE-991: Promotion can never pass no_scorecard from the UI

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-991` in `../Kobe-wt991`
- **Depends on:** none

## Plan

Fix items 1-4 of the ticket: draft evals of the identical package count; Run evals of this version
in the Promote panel and Evals by version; guide.

## Decisions

- `scorecardOf` (`services/server/src/skills/registry/promote-check.ts`) takes the newest completed
  full run that is either the version's own (as before, fresh per `requireFreshScorecard`) or a
  `draft` run in the same team (inside `withTeam`, `team_id` stated) whose `package_hash` equals
  the version's. A draft run of another package never counts, even with `requireFreshScorecard`
  off.
- Provenance of the draft run: the catalog scorecard and provenance schemas are strict protocol
  contracts (changed only in their own PR), so the run is recorded in the team audit row
  `skill.promoted` (`evalRunId?`, `evalFrom?: version|draft`) and the preview answers
  `scorecardFrom`. Nothing new leaves the team.
- Web: one component `VersionEvalRun` (`apps/web/components/skills/version-eval-run.tsx`): full mode
  only (promotion needs the baseline), estimate then confirm (sends `estimated` back, re-estimates
  on `estimate_stale`), progress via `useLiveEval`, `onFinished` re-reads the preview. Shown in the
  Promote panel on `no_scorecard`/`stale`; in Evals by version for the skill's latest version.
- Who may start a version eval stays the server's decision (existing route).

## Docs

- Guide: `docs/guide/agents/skills.md` Promote to the Site (new paragraph) and the manifest
  paragraph (no longer promises evals rerun by themselves).
- Release note: `docs/release-notes/2026-12-15-1057-promote-run-evals.yaml`.
- Audit table regenerated (`docs/audit-log.md`).
- Browser spec: `e2e/browser/tests/skill-manifest.spec.ts` checks the Run button in the panel.

## Evidence

- `services/server` `skill-promotion.db.test.ts`: 4 new cases (identical draft accepted and
  audited, different package refused, other team's draft refused, version run says `version`);
  RED on the old code, 17/17 green.
- `apps/web` `version-eval-run.test.tsx` (6) + `skill-eval-history.test.tsx` +
  `skill-promotion.test.tsx`: 20/20.

## After deploy

Promote lake-sql 1.0.1 for Chris (its draft run has the same package hash as team version 1).
