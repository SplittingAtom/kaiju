# KOBE-873 + KOBE-874: HTML iteration P1 (proposal frame route; Raw/Rendered and tabbed review)

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #786); earlier: in review (one PR for both tickets)
- **Branch / worktree:** `kobe-873-html-review` in `../Kaiju-wt873`
- **Spec:** `docs/specs/html-iteration.md` (PR #785), decisions HI7, HI8 and section 6 (Chris,
  2026-12-04)

## Plan

1. KOBE-873: `GET /v1/workspace/proposal-frame?proposal=&team=[&version=base]`, mirroring
   `GET /v1/workspace/frame` (KOBE-268) property by property; DB tests; OpenAPI catalog line and
   route inventory.
2. KOBE-874: HTML files in the editor (Rendered = the workspace frame, Raw = CodeMirror with the
   HTML language); proposal review in New version / Diffs / Old version tabs for HTML and
   Markdown (editor review and the card's inline review); guide.

## Decisions

- **Route module of its own** (`services/server/src/routes/workspace-proposal-frame.ts`), mounted
  at `/workspace` before `workspaceFileRoutes`: the proposed content lives in the
  `file.edit_proposed` run event, so it needs no workspace storage and is mounted (and documented,
  and in the route inventory) even where storage is off. Only `version=base` reads storage (503
  `sandbox_unavailable` without it).
- **Same properties as the workspace frame:** `mayLoadFrame` first (same-site, iframe only),
  strict query (unknown parameters 400), required `team` = active team (409 `team_mismatch`),
  `requireTeam` + `team.chat`, `.html`/`.htm` only (400 `not_frameable`), internal paths 404,
  1 MB cap (413), `workspaceFrameDocument` (WebRTC guard first), `FRAME_HEADERS`, audit
  `workspace.file_downloaded` `{userId, bytes}` inside the same transaction. Refusals keep the
  server-wide `X-Frame-Options: DENY`.
- **Owner from the session:** the event is found through `runs` → `threads` with
  `threads.owner_user_id = <session user>`, `deleted_at IS NULL`, `team_id` stated on every table
  (break-glass rule). Another member, another team, a deleted conversation and an expired proposal
  (events compacted after 7 days, D18) all get the same 404.
- **Review fixes (coordinator, security LOW-1..3):** the query names the proposal's `thread`
  (required), so the lookup goes thread → its runs → `run_events` by `(team_id, run_id)` before
  the JSON field is compared (no migration); the web carries the thread id on `ProposalView`.
  A proposal to a project file is served (either version) only while `loadAccess` still gives
  the caller view access, else 404. A committed or discarded proposal stays viewable: it is the
  caller's own content and the server records no outcome (comment on `findOwnProposal`).
- **Base version** (`version=base`, the Old version tab, also after the file moved on): looked up
  by the proposal's `base_sha256` in the caller's own workspace (for a project file: the project's storage): a live file with that content
  (the proposal's path first), else the workspace's content-addressed blob while held (not
  collecting, not lost). The bytes are re-hashed and must equal `base_sha256` (503 otherwise). A
  new-file proposal has no base (404).
- **Audit doc:** the `workspace.file_downloaded` row now says frames (and HTML proposals) count;
  same fields.
- **HTML read whole for Raw:** `readPlan` reads HTML up to 1 MB (whole only); over it the existing
  "too large" note. Non-UTF-8 HTML keeps the frame alone. `isTextPreview` now includes `html`, so
  the editor opens it; Rendered is the workspace frame of the saved file (reloads on a new
  version) with a note while a draft is unsaved.
- **`@codemirror/lang-html`** added to `apps/web` (MIT, already in the tree via lang-markdown, so
  the lockfile and `THIRD_PARTY_LICENSES.md` need no new package); `autoCloseTags: false`, like
  JSX (typing inserts only what is typed).
- **Tabs** (`components/files/proposal-tabs.tsx`): tab row with the decision buttons at its end, so
  Commit all / Discard all (card: Accept / Reject / Close) show on every tab; every panel stays
  mounted (hidden), so the Diffs editor keeps rejections and Commit all from any tab saves what
  Diffs holds. Arrow keys move between tabs.
- **Sources:** HTML New version = proposal frame; Old version = proposal frame `version=base`
  (falls back to the workspace frame for proposals recorded before `proposal_id`). Markdown
  renders client-side: New = proposed text, Old = the text the review started from (a stale
  Markdown proposal says the base is not shown).
- **Stale or dirty (tabbed):** the notice shows above the tabs, New/Old version stay viewable,
  Commit all is disabled, Diffs says to settle the notice. Non-tabbed files keep today's layout
  exactly (no Commit all while stale).
- **Inline card review gets the tabs** (project edits and new files): New/Old version for
  Markdown from the proposal and the project head's text; for HTML via the proposal frame. A new
  file's Old version says there is none.

## Open questions (for Chris or the coordinator)

- None open. Resolved: an HTML project-file proposal's base now comes from the project's own
  storage (any commit holding `base_sha256`, key checked with `servable`); the Opus security
  review passed (LOW-1..3 handled above).

## Docs

- `docs/guide/files/file-editor.md`: HTML row of "What opens how", Rendered/Raw for HTML, the
  tabbed review (editor and card), stale note.
- `docs/guide/whats-new.md`: "Review the agent's HTML pages".
- For-agents pages unchanged: the agent's tools and what it sees did not change.

## Evidence (acceptance criteria → test or command output)

- 873 ac-1, ac-2: `services/server/src/workspace-sync/workspace-proposal-frame.db.test.ts`
  (11 tests: headers + guard + audit, base and moved-on base, other member, own-conversation only,
  other/inactive team, expired and deleted conversation, cross-site/top-level, non-HTML and bad
  parameters, base over 1 MB 413, lost base 503, ex-member 403, no session 401, wrong thread 404, project base served, unviewable project 404).
- 873 ac-3: `openapi/catalog/conversations.ts` + `details/conversations.ts` (detailed line);
  `routes/__snapshots__/route-inventory.app.txt`; `src/openapi` tests pass.
- 874 ac-1: `apps/web/components/files/html-review.test.tsx` "opens Rendered in the workspace
  frame; Raw … edits and saves"; `file-viewer.test.tsx` HTML test updated.
- 874 ac-2, ac-3: `html-review.test.tsx` (tab order and selection, frame URLs, Commit all from New
  version honours a rejection, Discard all from Old version, Markdown tabs, stale proposal);
  `file-edit-project-card.test.tsx` (card tabs, new file has no old version).
- 874 ac-4: `html-review.test.tsx` "keep the Diffs view alone"; existing `file-editor.test.tsx`
  review tests unchanged and passing.
- 874 ac-5: guide pages above.
