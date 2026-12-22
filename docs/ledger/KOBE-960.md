# KOBE-960: Your Site proposals: server-side `mine` filter (KOBE-667 follow-up)

- **Status:** in review (PR #1012)
- **Branch / worktree:** `kobe-960` in `../Kobe-wt960`
- **Depends on:** KOBE-667 (cursor paging)

## Plan

- `GET /v1/memory/site-proposals?mine=true`: the signed-in member's own only, counts included,
  same cursor paging. Curators' list without `mine` unchanged; members always get their own.
- My memory's **Your Site proposals** reads every group with `mine` and drops the client filter
  (and its `userId` prop).
- OpenAPI catalog entry (query schema + summary); guide says what "closed" covers.

## Decisions

- `mine` is `"true" | "false"` (400 otherwise). There is no proposer-id parameter: the strict
  query schema refuses `proposer_id`, and the filter is always `who.userId`.
- New `workspaceSiteProposalListQuerySchema` (Workspace side only); the Site queue keeps
  `siteProposalListQuerySchema` and refuses `mine` (400).
- `counts` follow the filter, so they are the caller's own counts under `mine`.
- Guide wording on "closed": it lists everything that is not open now, which includes the
  `changes_requested` state; request-changes itself moves a proposal back to `awaiting_team`
  (decide.ts), so such proposals normally show with the waiting ones. Said so in the guide.
- Release note `2026-12-22-0559-your-site-proposals-own-only.yaml` (member): curators see a
  faster, complete list of their own.

## Open questions (for Chris or the coordinator)

- None.

## Evidence (acceptance criteria → test or command output)

- ac-1: `services/server/src/memory/memory-site-proposals-paging.db.test.ts`, describe
  "mine=true: only the caller's own, paged (KOBE-960)": curator's own 120 across 50-row pages,
  own counts, closed 4; without mine / mine=false still 270; member own either way;
  `proposer_id` → 400, `mine=yes` → 400, Site queue `mine` → 400. Red before, green after.
- ac-2: `apps/web/components/memory/site-proposals/site-proposals.test.tsx` "Your Site
  proposals (My memory)": every list and Show more called with `{ mine: true }`; the API client
  sends `mine=true` only when asked. Guide: `docs/guide/memory.md` (Propose a memory to the Site).
