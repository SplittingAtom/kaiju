# KOBE-972: Audit log viewer for the Site and Workspace audit panes

- **Status:** merged (PRs #943, #944, #945); earlier: in review (three stacked PRs: index → server → web)
- release-note: none for the index and server PRs: the server PR only adds two items to the Site guide's list of hidden fields; the web PR adds the viewer's note.
- **Branch / worktree:** `kobe-972-index`, `kobe-972`, `kobe-972-web` in `../Kaiju-wt972`
- **Depends on:** KOBE-970/971 (queue order only, AL-4). KOBE-997 (shared console panel) was not
  merged at start, so the detail panel is built on the existing `SidePanel`.

## Plan

1. **Index** (`0294_audit_log_search_index.sql`): SQL-only, concurrent GIN trigram index on
   `(action || ' ' || target::text)` (`audit_log` has no RLS, so ILIKE may be an index condition).
2. **Server**: `q` on `/v1/site/audit`, `/v1/team/audit` and both exports; `GET .../events/{id}`
   permalinks; exports take the list filters; `audit.exported.filtered`.
3. **Web**: shared `LogViewer` used by both panes; guide page; admin release note; gate1 spec.

## Decisions

- **Search semantics:** case-insensitive substring over the action and the target's top-level
  values (not key names or JSON punctuation); `%`, `_`, `\` literal; 1-200 characters, no control
  characters. The index condition is the JSON-escaped text (a superset); the exact check follows.
- **Site wall (search):** on the Site log a Workspace event matches only on keys the Site view shows
  (`SITE_SEARCH_WALL` = the view's allow-list and per-action hides), so a search can never confirm a
  hidden thread id or folder name. `listAuditEvents` throws when given `q` without the wall (fail
  closed). The Workspace view searches its full record.
- **Hidden by decision (Chris, 2026-12-14):** the Site view and Site search drop
  `skill.draft.created`'s `name` and `mcp.tool_call`'s `reason` (per-action hides, out of the
  reviewed map); the Workspace's own view keeps both. Tests: `site-view.test.ts`,
  `audit-viewer.db.test.ts`. Values already forwarded or exported earlier can't be recalled.
- **Wall fix found on the way:** `thread_folder.renamed` showed the old and new folder names to the
  Site (`from`/`to` are allowed keys because they are ids elsewhere); now hidden per action like
  `thread_folder.created`'s `name`.
- **Review fixes (#944):** `q` needs 3-200 characters (the trigram index can't serve fewer; 400
  with a hint); searches on the list endpoints are rate limited to 60 a minute per admin
  (`audit-search:<user>`), apart from the six exports a minute. Guard: `SITE_SHOWN_CONTENT_BY_ACTION`
  in `site-view.ts` lists, per Workspace action, every content-like key (`name`, `from`, `to`,
  `value`, `reason`, `requestReason`, `cancelReason`) the Site view shows; `site-view.test.ts` fails
  on any other until it is reviewed (or hidden per action). The server erases IP and user agent past
  retention, so permalinks lose them too (`audit-viewer.db.test.ts`).
- **Guard caught on main:** KOBE-996's `skill.team.renamed` `from`/`to` (team skill names). Chris,
  2026-12-15: hidden from the Site view and Site search like draft names (per-action hide); the
  Workspace's own view keeps them.
- **Not recallable:** folder names from `thread_folder.renamed` already sent to SIEM forwarding or
  downloaded in Site exports before the folder-rename fix stay wherever they went.
- **Live tail:** reuses the existing `after` cursor (events newer than the newest shown, oldest
  first, same filters), polled every 5 s while Follow is on; no LISTEN/NOTIFY channel needed.
- **Permalinks:** `/v1/site/audit/events/{id}` (Site view, trimmed by the wall) and
  `/v1/team/audit/events/{id}` (inside `withTeam`, only the team's own; 404 otherwise).
- **Export of the current view:** the existing rate-limited endpoints accept `action`, `category`,
  `actorId`, `q` (and `teamId` on the Site); `audit.exported` records `filtered: true` when any of
  them narrowed it, never which (search text could be anything a person typed).
- Admin MCP audit tool unchanged (its pinned schema stays as it is; not part of this ticket).

- **Web:** one `LogViewer` (`apps/web/components/admin/audit/`) for both panes: grid semantics
  with `aria-activedescendant` (one tab stop; j/k, arrows, Home/End, PageUp/Down, Enter), fixed
  32 px rows virtualised with `@tanstack/react-virtual` (MIT; a measured-height fallback keeps it
  testable without layout), detail panel on the existing `SidePanel` (KOBE-997's panel was not on
  main), JSON tree on native `<details>`. Follow polls `after` every 5 s and pauses while the list
  is scrolled or an event is open. View state in the URL (`q`, `action`, `category`, `actorId`,
  `teamId`, `range`, `since`, `until`, `event`); the console home's `?category=` links still work.
  Export downloads through `apiDownload` (team header) and `saveBytes`.
- **Review fixes (#945):** the search is never written to or read from the URL (coordinator
  decision: it may hold names); Follow on an empty view reads the log's newest event once and tails
  after it; one poll in flight at a time; the list keeps at most 5,000 rows (Follow drops the oldest
  and re-opens the older cursor, scrolling stops at the cap, a notice says so); the active row is
  always rendered (range extractor), so `aria-activedescendant` never names a missing row.
- **Docs:** new guide page `docs/guide/admin/audit-log.md`; links from `site-admin.md` and
  `team-admin.md`; release note `2026-12-15-0626-audit-log-viewer.yaml` (admin). No For-agents
  change: the admin MCP audit tool is unchanged and sandboxes never see the console.

- **Pending (#943, after the gate1 deploy):** measure audit insert latency and the
  `audit_log_search_trgm_idx` size there and record them here.

## Open questions (for Chris or the coordinator)

- None blocking. For a later look (listed in the reviewed map, unchanged here): free-text strings
  the Site still sees: `mcp.list_refused` `reason`, `egress.connection` `from`/`to` (hosts).

## Evidence (acceptance criteria → test or command output)

- DB: `packages/db/src/audit-search.db.test.ts` (search, wall, escaping, tail, permalinks) 11/11.
- Server: `services/server/src/audit/audit-viewer.db.test.ts` (routes: search per view and wall,
  tail, permalink visibility Site vs Workspace, client details on the Site permalink, filtered
  exports) 7/7; `site-view.test.ts` 7/7; OpenAPI and route inventory updated.
- Web: `components/admin/audit/log-viewer.test.tsx` (search, URL state, click-to-filter, keyboard,
  infinite scroll, Follow and pause, export, permalinks, Site Workspace filter, axe list + open
  panel) 12/12; `view-state.test.ts` 5/5; ported `site-audit-page.test.tsx` (PII hours, rename
  notes, plain text, integrity) 14/14; `via-agent`, `break-glass-pages`, `summary-tiles` updated.
- Browser (gate1, after deploy): `e2e/browser/tests/audit-log-viewer.spec.ts` (both panes);
  `console-sections` and `kaiju-admin-mcp` specs moved to the grid and the detail panel.
