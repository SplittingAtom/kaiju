# KOBE-972: Audit log viewer for the Site and Workspace audit panes

- **Status:** in review (three stacked PRs: index → server → web)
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
- **Wall fix found on the way:** `thread_folder.renamed` showed the old and new folder names to the
  Site (`from`/`to` are allowed keys because they are ids elsewhere); now hidden per action like
  `thread_folder.created`'s `name`.
- **Live tail:** reuses the existing `after` cursor (events newer than the newest shown, oldest
  first, same filters), polled every 5 s while Follow is on; no LISTEN/NOTIFY channel needed.
- **Permalinks:** `/v1/site/audit/events/{id}` (Site view, trimmed by the wall) and
  `/v1/team/audit/events/{id}` (inside `withTeam`, only the team's own; 404 otherwise).
- **Export of the current view:** the existing rate-limited endpoints accept `action`, `category`,
  `actorId`, `q` (and `teamId` on the Site); `audit.exported` records `filtered: true` when any of
  them narrowed it, never which (search text could be anything a person typed).
- Admin MCP audit tool unchanged (its pinned schema stays as it is; not part of this ticket).

## Open questions (for Chris or the coordinator)

- None blocking.

## Evidence (acceptance criteria → test or command output)

- DB: `packages/db/src/audit-search.db.test.ts` (search, wall, escaping, tail, permalinks) 11/11.
- Server: `services/server/src/audit/audit-viewer.db.test.ts` (routes: search per view and wall,
  tail, permalink visibility Site vs Workspace, client details on the Site permalink, filtered
  exports) 7/7; `site-view.test.ts` 7/7; OpenAPI and route inventory updated.
