# KOBE-877: HTML iteration P3b: record versions on reviewed changes and History in the editor (HI4, HI6)

- **Status:** merged (PR #799)
- **Branch / worktree:** `kobe-877-file-history` in `../Kaiju-wt877` (from KOBE-876's branch, PR #797)
- **Depends on:** KOBE-876 (`workspace_file_versions`, retention sweep, Site setting keys).

## Plan

Writer in the save's manifest transaction; History, Compare and Restore routes and UI; the Site
console fields for the two retention settings KOBE-876 added; guide.

## Decisions

- **Writer** (`services/server/src/workspace-files/versions.ts`): called by `saveManifest`
  (`save.ts`) after the base, quota and checkout checks, under the workspace lock it already
  holds, in the same transaction as the manifest row. Refuses (503, nothing saved) when the new
  content's `workspace_blobs` row is not held (marked `deleting`, or already freed since the
  save's pre-check: security review LOW 1) or the replaced content's is marked `deleting`
  (KOBE-876 rule; gc.ts marks under the same lock; a live row's content is never freed). Only callers that pass `version` record: the editor's save route
  (`member_save` or `proposal_commit`) and Restore; server writes (notebook outputs) do not.
- **before_review once per review start:** recorded when the replaced live content (≤ 1 MB) is not
  the newest version's content, i.e. the agent wrote the file directly since the last reviewed
  change; then the change's own version. Numbering `max(version)+1` under the lock (unique index
  as backstop).
- **Text only:** the written content must be UTF-8 without NUL and ≤ 1 MB (`FILE_VERSION_MAX_BYTES`);
  otherwise the save goes through without versions. The replaced content is checked for size only
  (the editor loaded it as text).
- **Proposal commit:** the save takes `proposal` + `thread` (both or neither); the server looks the
  proposal up as the proposal frame does (caller's own, non-deleted conversation, not a project
  file) and requires the same path; a proposal it cannot verify (expired with its run's events,
  another member's or file's) is ignored and the save records a plain `member_save` (security
  review LOW 2: an expired proposal must not block the save). The version stores the event's run, tool call and
  summary. The web sends them from the review's Commit all and the card's Accept of a new file.
- **Restore** (`POST /v1/workspace/file-versions/{id}/restore {base_sha256?}`) reads the version's
  object (hash checked) and writes it through `saveWorkspaceFile` (base check, quotas, lock,
  `workspace.file_saved` audit), recording origin `restore`. Rows are never updated.
- **Visibility:** every query names the caller's (team, user) inside `withTeam`; paths that are
  internal or read-only for the caller now (`projects/` outside their checkout, `uploads/`) answer
  404, so versions of a checkout given up are not shown.
- **New frame route** `GET /v1/workspace/version-frame?version=&team=`: copy of the workspace
  frame's handling (`mayLoadFrame` first, strict query, active-team check 409, `.html/.htm` only,
  1 MB cap before and after reading, `FRAME_HEADERS`, `workspaceFrameDocument` (WebRTC guard),
  audited `workspace.file_downloaded`), plus a SHA-256 check of the bytes. Needs security review.
- **Content route** `GET /v1/workspace/file-versions/{id}`: attachment, octet-stream, nosniff,
  no-store, audited as a download. All four routes are mounted with the workspace file routes
  (`team.chat`, 503 without storage), like `PUT /v1/workspace/file` (not in OpenAPI either).
- **Site settings:** `fileVersionKeepVersions` (1–1000) and `fileVersionKeepDays` (1–3650) on
  `/v1/site/settings` (site.settings.manage), audited `site.settings.updated` with settings
  `file_version_keep_versions` / `file_version_keep_days` only when the value in force changes.
  Console form "File version history" in Site › Settings.
- **Web:** History toolbar action (folds into More) and ⋯ menu item `file-history` (writable text
  files); the request travels through `EditDraftStore.requestHistory` so it also reaches an editor
  that mounts later. Compare reuses `ProposalTabs` (HTML via the version frame only, Markdown via
  the safe renderer, others Diffs alone); the Diffs editor is read-only without merge controls.

## Docs

`files/file-editor.md` (toolbar, new section History, Compare and Restore), `whats-new.md`,
`admin/site-admin.md` (File version history), `reference/retention-and-deletion.md`,
`for-agents/working-in-a-sandbox.md` (Versions). `docs/audit-log.md` regenerated.

## Evidence

- ac-1: `services/server/src/workspace-sync/workspace-file-versions.db.test.ts` (recording,
  before_review, proposal commit, binary/large, deleting refused); web
  `apps/web/components/files/file-history.test.tsx` (commit names the proposal).
- ac-2, ac-3: same DB file (list, own only, content, frame headers/checks/audit, restore);
  `file-history.test.tsx` (list, Compare tabs, version frame not srcdoc, Restore);
  `file-row-menus.test.ts`; `apps/web/lib/files/versions.test.ts`.
- Settings: `services/server/src/routes/site-settings-file-versions.db.test.ts`,
  `apps/web/components/admin/site-pages.test.tsx`.
- ac-4: guide pages above.
