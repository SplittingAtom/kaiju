# KOBE-642: MCP Apps: per-tool admin grants let a specific app call a write tool

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** in progress (migration PR #856, feature PR stacked on it)
- **Branch / worktree:** `kobe-642-app-tool-grants` in `../Kaiju-wt642`; migration on `kobe-642-app-tool-grants-db`
- **Depends on:** KOBE-656 (merged), KOBE-639 (merged)

## Plan

1. #856: team table `app_tool_grants` (key team/connector/template/tool; input-schema hash,
   annotations, template pinned hash), FKs to `team_connectors` and `connector_ui_resources`
   (cascade), RLS ENABLE + FORCE, probe fixture, deletion plan.
2. Feature: decision order (contract), grant/revoke API + audit, invalidation, write bucket,
   Team console checkbox, re-approval warnings, docs.

## Decisions

## Open questions (for Chris or the coordinator)

## Evidence (acceptance criteria → test or command output)
