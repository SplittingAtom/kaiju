# KOBE-642: MCP Apps: per-tool admin grants let a specific app call a write tool

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PRs #856, #858); earlier: in progress (migration PR #856, feature PR stacked on it)
- **Branch / worktree:** `kobe-642-app-tool-grants` in `../Kaiju-wt642`; migration on `kobe-642-app-tool-grants-db`
- **Depends on:** KOBE-656 (merged), KOBE-639 (merged)

## Plan

1. #856: team table `app_tool_grants` (key team/connector/template/tool; input-schema hash,
   annotations, template pinned hash), FKs to `team_connectors` and `connector_ui_resources`
   (cascade), RLS ENABLE + FORCE, probe fixture, deletion plan.
2. Feature: decision order (contract), grant/revoke API + audit, invalidation, write bucket,
   Team console checkbox, re-approval warnings, docs.

## Decisions

- Decision order as the contract: rule 1 (pinned, app-visible, exposed) → args → no grant on a
  write → `app_tool_not_granted` → site deny / team deny / ask (`app_no_prompt`) → risk ≠ read
  only when granted. `tool_not_read_only` stays in the vocabulary for old rows, no longer decided.
- Template hash in the grant = `connector_ui_resources.pinned_hash` (bytes + declared `_meta.ui`),
  so any re-approval of the template clears it. Tool = SHA-256 of canonical `input_schema` +
  annotations; a description-only re-approval keeps the grant.
- Clearing: FKs cascade on team-connector removal and template removal; after tool/template
  approval and a refresh that removed tools, `clearStaleAppGrants` visits every team with
  `scanTeams()` (accepted exception, no new setter) and deletes + audits (`mcp.app_grant.cleared`,
  system actor). The call path also checks the hashes and clears a void grant it meets, so a
  failed sweep never lets one through.
- Re-approval screens: tools/templates review responses carry `appGrants` (count over teams);
  the web warns "N app write grants will be removed"; approve responses return `appGrantsCleared`.
- Write bucket: `app-call-write`, 10/min per member and app (burst 10), shared in Postgres.
- Security review (Opus, no blockers) fixes: grants that hang on a template, the connector's URL
  or the team's enablement are cleared with an `mcp.app_grant.cleared` row in the same transaction
  before those rows go (`template_removed`, `connector_url_changed`, `connector_disabled` with the
  admin as actor); the FK cascade stays the backstop. A write-bucket refusal carries `grantId`.
  The refresh sweeps after any drift. Left as is (accepted): a revoke landing while a call is in
  flight does not stop that call (decided before the proxy call, as for every app call).
- Grants need confirm when `destructiveHint !== false` (unannotated counts as destructive).
- A grant on a tool the saved exposure leaves out is refused (409 `not_exposed`); an existing one
  stays but is inert; the checkbox is disabled with the reason.

## Open questions (for Chris or the coordinator)

- Pre-existing: annotations are not part of a tool's pin hash, so an annotation-only change
  upstream never drifts (the pinned annotations stay). Grants follow the pinned annotations, so
  they are safe, but such a change is invisible to site admins. Separate ticket?

## Evidence (acceptance criteria → test or command output)

- ac-1..ac-7, write bucket: `services/server/src/apps/app-grants.db.test.ts` (8 tests).
- Decision order: `services/server/src/apps/decide.test.ts`.
- UI: `apps/web/components/admin/team-connectors-page.test.tsx` ("App write grants"),
  `apps/web/lib/admin/api/site/connector-app-grants.test.ts`.
- Docs: connectors-and-apps, admin/team-admin, admin/site-admin, building-mcp-apps, whats-new.
