# KOBE-667: Site console merge target: search Site memories beyond the first 100; page the proposal lists

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-667-site-memory-search` in `../Kaiju-wt667`
- **Depends on:** KOBE-403 (Site proposal API), KOBE-404/405 (the two consoles)

## What already existed on main

- **Server-side search of Site memories already existed.** `GET /v1/memory/semantic/items`
  takes `q` (zod in `@kaiju/protocol`, 1..200 chars, `SEMANTIC_MEMORY_QUERY_MAX`) since KOBE-378:
  FTS (`websearch_to_tsquery`) or trigram similarity ≥ 0.3 on the current wording, through the
  Site path of the item store (`inStore`, the Site scope's own read rules and switches). It had no
  test and the web never sent it. So the picker only needed the web half, and no protocol change
  (contracts change only in their own PR).
- **Paging did not exist** on either Site proposal list (`/v1/memory/site-proposals`,
  `/v1/site/memory/proposals`): `limit` ≤ 100 and nothing more.

## Decisions

- **Search in the picker** (`site-proposal-merge.tsx`): a search form (Enter or **Search**,
  `maxLength` 200, trimmed and capped again in `listPath`) re-lists the Site memories with `q`;
  similar ones stay first; **Clear search** goes back to the newest 100. A line says when the list
  is the newest 100 (more exist) so the curator knows to search.
- **Ranking stays newest-first** for `q` (the list route's order, keyset cursor on change time).
  KOBE-664's hybrid scoring was not reused: it needs a model call per query (the vector leg) and
  relevance order breaks the list's keyset paging; a picker only needs "find it". Keyword
  matching is the same FTS + trigram the selector's keyword leg uses.
- **Paging the proposal lists:** server-only schema (`proposals/site/schemas.ts`, not protocol)
  gains `cursor` (opaque, ≤ 512 chars, an unknown cursor is a 400) and the answers `next_cursor`.
  Keyset on (creation µs, id) in the list's own order (open states oldest first, others newest
  first), so new proposals never repeat or shift a page. Page size stays ≤ 100.
- **`state=closed`** (decided, withdrawn, or open past expiry) so the Workspace console's
  **Closed** group pages on its own; before, it was the newest 100 of all states filtered on the
  client, so open proposals could crowd closed ones out.
- **RLS / walls unchanged:** `site_memory_proposals` is site-wide with no RLS; every read keeps
  its audience filter (`from_team_id` for the Workspace side inside `withTeam()`, a Team admin's
  confirmation for the Site side, `proposer_id` for a member). The cursor only narrows.
- **Web:** Workspace console › Memory › To the Site: **Show more** per group (labelled
  "Show more <group>"), "Showing N of M …" kept. Site console › Memory › Proposals: **Show more**
  under the list with "Showing N of M.". My memory › Your Site proposals: says when a list holds
  more than its first 100 (a member with > 100 own proposals; no Show more there, see below).
- **Routes:** query params change (`cursor`, `state=closed`) and responses gain `next_cursor` on
  both list routes; the OpenAPI catalog is updated. `openapi.json` is not committed.

## Docs

- `docs/guide/memory.md`: Confirm Site proposals (Show more, 100 at a time), Decide on Site
  proposals (Show more; **Search Site memories** in Merge into existing…).
- `docs/guide/admin/site-admin.md`: Memory › Proposals bullet. No "For agents" change: agents
  never act on Site proposals and their recall is unchanged.

## Open questions (for Chris or the coordinator)

1. Workspace memory proposals (KOBE-397, `memory/proposals/rows.ts`) cap at 50 open + 50
   decided with no paging either; not in this ticket's wording. File a follow-up if wanted.
2. Your Site proposals (My memory) shows a note, not **Show more**, past 100 per list.

## Evidence (acceptance criteria → test or command output)

- Server: `services/server/src/memory/memory-site-proposals-paging.db.test.ts` (6 tests: both
  sides page past 100 without gaps or repeats and in order, `closed` newest first, member and
  other-Workspace walls, bad/oversized cursor and limit refused, Site memory found by `q` beyond
  the newest 100, 201-char `q` refused). Existing `memory-site-proposals.db.test.ts` and
  `memory-site-proposal-sweeps.db.test.ts` still pass (42 tests together).
- Web: `site-proposals.test.tsx` (admin: search for merge target, Show more), 
  `components/memory/site-proposals/site-proposals.test.tsx` (groups read on their own incl.
  `closed`, Show more), `lib/memory/items-api.test.ts` (`q` trimmed, capped, accepted by the
  protocol schema), `memory-consoles.test.tsx` (wire paths).
