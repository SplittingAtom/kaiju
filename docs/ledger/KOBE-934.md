# KOBE-934: Site-level member credentials for MCP connectors

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** in progress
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
- URL binding by a `url_sha256` column checked on every read (KOBE-303 rule); AAD is user + connector.

## Open questions (for Chris or the coordinator)

## Evidence (acceptance criteria → test or command output)

- ac-1: `docs/specs/site-member-credentials.md`.
