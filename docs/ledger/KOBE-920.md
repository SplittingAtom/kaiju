# KOBE-920: Proposed file edits open on the Diffs tab

- **Status:** merged (PR #848); earlier: in review (PR shared with KOBE-921)
- **Branch / worktree:** `kobe-920-921-diffs-tab-collapse-edges` in `../Kaiju-wt920`
- **Depends on:** KOBE-874 (HI8)

## Plan

`ProposalTabs` gains `initialTab` (default `"new"`); `proposal-review.tsx` (artifact column) and
`proposal-inline-review.tsx` (chat card) pass `"diffs"`. Comparisons (`file-history.tsx`,
`artifact-compare.tsx`, `commit-compare.tsx`) keep the default.

## Decisions

- Artifact version Compare and project commit Compare keep New version too, like History
  Compare: the ticket names only proposals.
- HI8 in `docs/specs/html-iteration.md` gets an amendment note rather than a rewrite.

## Open questions (for Chris or the coordinator)

- none

## Evidence (acceptance criteria → test or command output)

- **ac-1** `apps/web/components/files/html-review.test.tsx` "opens on Diffs (920 ac-1)…" and
  "Accept, Reject and Commit all work straight from the opening Diffs tab"; chat card:
  `file-edit-project-card.test.tsx` (tabs `Diffs:true`, Accept from Diffs).
- **ac-2** `file-history.test.tsx` asserts Compare's tabs selected `true,false,false` (New version).
- **ac-3** Doc comments in `proposal-tabs.tsx`, `proposal-review.tsx`,
  `proposal-inline-review.tsx`; guide `docs/guide/files/file-editor.md` (review opens on Diffs;
  Compare opens on the first tab); `docs/guide/whats-new.md` entry. `docs/file-editing.md` does
  not name the opening tab: unchanged.
