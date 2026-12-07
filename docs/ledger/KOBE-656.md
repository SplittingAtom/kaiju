# KOBE-656: MCP Apps: implement ui/open-link (open a link in a new tab)

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** in progress
- **Branch / worktree:** `kobe-656-app-open-link` (feature), `kobe-656-link-origins-migration`
  (migration, lands first) in `../Kaiju-wt656`
- **Depends on:** none

## Plan

1. Migration PR: `connectors.link_origins text[]` (site table, no RLS): https origins, optional
   leading `*.`, optional port, no path; at most 32; checked in SQL (`connectors_link_origins`).
2. Feature PR: bridge `ui/open-link`, member route that decides and audits, admin allowlist
   editor next to the template pins, confirm dialog, docs.

## Decisions

- Binding (Chris 2026-12-06): a URL outside the allowlist shows Kaiju's confirm dialog; an
  allowlisted https URL opens directly with `noopener,noreferrer` after a gesture in that frame.
  Frame sandbox unchanged (`allow-scripts` only).
- The allowlist is a column on `connectors` (site-wide, like the pins), not a team setting.

## Open questions (for Chris or the coordinator)

## Evidence (acceptance criteria → test or command output)
