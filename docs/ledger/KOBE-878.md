# KOBE-878: HTML iteration P4: Compare everywhere and chained proposals (HI9, HI10)

- **Status:** merged (PR #800)
- **Branch / worktree:** `kobe-878-compare-chained` in `../Kaiju-wt878`, from KOBE-877's branch
  (PR #799)
- **Spec:** `docs/specs/html-iteration.md` HI9, HI10 (decisions in section 6 are final)

## Plan

Server first (where "based on" is decided, and the two routes the web needs), then the web
(three-way merge, chained review, artifact and commit Compare), then the guide.

## Decisions

- **"Based on" is decided by the server** (`sandbox-wire/file-edit-propose.ts`,
  `pendingProposal`) when it records the proposal, from the conversation's own events: the newest
  earlier `file.edit_proposed` to the same path in a run of the **run's own thread** (the frame's
  `thread_id` must be the run's, and the thread's owner the run's member), counted only while it
  has the same `base_sha256` (or still no file) and the same `project_id`, i.e. the file has not
  changed since, so it was not committed. Recorded as `based_on_proposal_id` on the event
  (`@kaiju/protocol` file-editor.ts, optional). The model's input never names it, so a model
  cannot base on another conversation's proposal. Commit is unchanged: it saves the newer
  proposal's `content` at `base_sha256` through the existing save with the proposal+thread check
  (KOBE-877); project files still commit through from-proposal (exactly the recorded content).
- **Web, chained:** `FileReviewStore` learns every proposal a card shows (and the thread's list),
  marks the one a newer proposal names as replaced ("Replaced by a newer proposal.", no Review; an
  open review of it shows the notice with Discard only). The newer review's Diffs start from the
  older proposal's content and Old version is the older proposal (HTML via the existing proposal
  frame of that proposal, Markdown rendered). If the member already discarded the older one, the
  review starts from the file instead (display only).
- **Apply to the current file:** when the file moved on, the review fetches the base content
  (new `GET /v1/workspace/proposal-base?proposal=&thread=`) and runs a line three-way merge in the
  web (`lib/files/merge3.ts`). Changes that overlap or touch (insertions at the same place too)
  refuse: Discard only. A clean merge becomes the Diffs' content against the current file, and
  Commit all saves at the current file's version with the proposal named (no new save path).
  Project-file proposals (card review) keep Discard only.
- **New route `GET /v1/workspace/proposal-base`** (in `routes/workspace-proposal-frame.ts`):
  same lookup as the proposal frame (owner from the session, the named conversation, not deleted,
  internal paths 404, project only while viewable), same base search and SHA-256 check, 1 MB cap;
  answered as a download (attachment, octet-stream, nosniff, no-store), audited
  `workspace.file_downloaded`. Any file kind (the merge needs text files too). Needs security
  review.
- **New frame route `GET /v1/projects/{id}/commits/{seq}/frame?path=&team=`**
  (`routes/project-commits/history.ts`): the workspace frame's properties one by one
  (`mayLoadFrame` first, strict query, active-team check 409, `.html/.htm` only, 1 MB cap before
  and after reading, `servable` key check, SHA-256 of the bytes checked, `workspaceFrameDocument`,
  `FRAME_HEADERS`, audited `workspace.file_downloaded`). Access is the project's: anyone who may
  view it (`team.read` + project view, like the file download beside it), not `team.chat`.
  Needs security review.
- **Artifacts** need no new route: Compare uses the existing per-version frame route
  (`/v1/artifacts/{id}/versions/{n}/frame`) and content route. VersionNav gets **Compare with
  previous** and a **Compare with version** picker; HTML/SVG and Markdown get the tabs, other
  kinds Diffs alone.
- **Project commits:** History gets a checkbox per commit and **Compare**; the files that differ
  come from the two trees' SHA-256s (`treeChanges`), each file opens in the tabs (HTML via the
  commit frame, Markdown rendered, others Diffs alone; non-UTF-8 or over 1 MB shows a note).
- The `propose_file_edit` tool description (sandbox image) is unchanged; the for-agents page says
  how chaining works.

## Docs

`files/file-editor.md` (Proposals that build on each other; When the file changed after the
proposal; Compare for artifacts and project commits), `getting-started/layout.md` (artifact
Compare), `for-agents/working-in-a-sandbox.md` (chained proposals), `whats-new.md`.

## Evidence

- ac-1: `apps/web/components/chat/artifact-compare.test.tsx`,
  `apps/web/components/projects/commit-compare.test.tsx`,
  `services/server/src/projects/project-commit-frame.db.test.ts`.
- ac-2: `services/server/src/files/file-edit-propose.db.test.ts` "chained proposals";
  `apps/web/components/files/chained-proposals.test.tsx`; `packages/protocol/src/file-editor.test.ts`.
- ac-3: `apps/web/lib/files/merge3.test.ts`; `chained-proposals.test.tsx` (apply, overlap);
  `services/server/src/workspace-sync/workspace-proposal-frame.db.test.ts` (proposal-base).
- ac-4: guide pages above.
