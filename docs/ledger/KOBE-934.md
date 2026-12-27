# KOBE-934: Site-level member credentials for MCP connectors

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PRs #889, #891); earlier: in review (migration PR #889; feature PR stacked)
- **Branch / worktree:** `kobe-934-site-member-credentials` (spec + migration),
  `kobe-934-site-credentials-feature` (stacked feature) in `../Kaiju-wt934`
- **Depends on:** none

## Plan

1. Spec `docs/specs/site-member-credentials.md` (ac-1), owner decisions of 2026-12-09.
2. Migration PR: `member_connector_credentials`, `team_connectors.member_site_credentials`,
   user-table tenancy class, `withUser()`, user-setter guard, user probe suite, CLAUDE.md exception.
3. Feature PR stacked on 2.

## Decisions

- Admin site key vs switch: modes never mix today, so switch off means not connected, no fallback
  (spec §2.1).
- Setting named `kaiju.user_id` (new, not an installed name).
- Team transactions read Site facts through `connectors/site-credential-facts.ts` (a separate
  `withUser()` transaction on the server pool, set by `createServerDeps`), so the run-start
  resolver, chat connectors, MCP Apps and Smart Starters need no `db` threading.
- Reveal and the KOBE-778 refresh run against a `GrantStore` (team grant or Site credential);
  the Site store's gate key is per user + connector, shared by every team.
- `mcp.tool_call` / `mcp.app_call` carry `credential: member_site`; the MCP proxy accepts the
  new `source` (logs only).
- Switch changes reuse `mcp.connector.team_changed` (`change: member_site_credentials`).
- Connector URL/kind/mode change or removal: Site rows stop counting at once (url_sha256, kind and
  mode checks) and `dropConnectorGrants` deletes them, one `withUser()` per user.
- Deactivation hook + reactivation delete Site credentials; the offboarding sweep re-checks
  accounts deactivated in the last 30 days. The KOBE-425 start-up key count skips the user table
  (no cross-user read).
- URL binding by a `url_sha256` column checked on every read (KOBE-303 rule); AAD is user + connector.

- Review of #891: Site facts are read before the team transaction (routes, apps, chips) or, inside
  run start and queued app cards, on a dedicated 4-connection Site facts pool (`deps.ts`), never a
  second main-pool connection; the module-level source is gone. Concurrency test: 30 run resolves
  - 30 connector lists (3x the main pool) finish under 8 s.
- OAuth promote MOVES the grant (coordinator decision; Chris 2026-12-09: fine if it breaks the old
  token, not in production): Site row first, Workspace grant deleted right after
  (`mcp.grant.removed`, `moved_to_site`); old refresh state not preserved; member signs in again
  if the provider refuses. API keys keep the "remove the copy?" question.
- Re-review: a half-done OAuth move (Site row stored, Workspace delete failed) is finished by
  re-running promote (`exists` + OAuth deletes the Workspace grant); tests for that and for two
  concurrent promotes (one Site row, one `added` audit row).
- Promote is one insert (`ON CONFLICT DO NOTHING`); `credential: member_site` only when a Site
  credential exists (switch + grant read with the connector, no extra team transaction).

## Open questions (for Chris or the coordinator)

## Evidence (acceptance criteria → test or command output)

- ac-1: `docs/specs/site-member-credentials.md`.
- ac-3 (migration PR): `packages/db/src/user-probe.db.test.ts` (another member, a team transaction
  of a shared team with a Workspace admin, break-glass settings: zero rows; no insert/update/delete
  across users), `user-setters.test.ts`, catalog user-table checks; `@kaiju/db test:db` 151 files /
  2733 tests green locally.
- ac-2/ac-3/ac-4: `services/server/src/connectors/site-credentials.db.test.ts` (12 tests: used in
  two Workspaces, never served to another member or a Workspace admin, invisible to the app role
  in a team transaction, precedence, switch off with no fallback, promote, URL change, leaving a
  Workspace keeps it, deactivation deletes it).
- ac-5: guide `connectors-and-apps.md`, `admin/team-admin.md`, `admin/site-admin.md`,
  `for-agents/asking-for-access.md`, `whats-new.md`.
- Docs: the migration PR changes nothing a member or admin sees (no guide change); the feature PR
  carries the guide pages.
