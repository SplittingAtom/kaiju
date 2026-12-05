# KOBE-900: New-memory toast above the composer with Review now

- **Status:** in review (PR #TBD)
- **Branch / worktree:** `kobe-900-memory-toast` in `../Kaiju-wt900`
- **Depends on:** none

## Plan

- `use-learn.ts` already announces a watched pass that ended on the thread on screen
  (`announcePassCompleted`, `arrival.ts`). The toast (`components/chat/memory-toast.tsx`, mounted
  in the composer above the panel) listens (`onPassCompleted`), reads To review's list for the
  thread and keeps the candidates whose `passId` is that pass: one toast per pass, none for
  another thread (the hook drops reads for a thread no longer on screen; the toast checks again).
- Review now: `memory-review-dialog.tsx`, a chat dialog (Radix, chat portal) over the
  conversation. Destinations = the candidate's `allowedScopes` (the server's `rules.ts`, the same
  list To review offers: `MEMORY_CANDIDATE_SCOPES` plus `portable` for a preference) labelled with
  `SEMANTIC_MEMORY_SCOPE_LABELS`, plus Discard. Calls: `save` (with `scope`/`statement`/
  `targetVersion` as the card sends them), `dismiss`, and `propose` for Workspace memories from a
  non-curator (To review's Propose…). No server change.
- Timing: `use-toast-life.ts` (30 s shown, 5 s fade, gone; hover/focus pauses and restores and
  restarts the 30 s; reduced motion: no fade).
- After Save the dialog fires `announceReviewChanged`; `use-learn.ts` re-reads the state, so the +
  count updates; To review lists from the server when opened.

## Decisions

- **The toast replaces To review opening by itself** (KOBE-396's `useReviewArrival` push of
  `/me/memory?review=1` over the chat). Both at once would cover the toast with a modal panel.
  `useReviewArrival`/`arrivalFor` removed; the bell notice is marked seen on Review now (was: on
  auto-open). e2e `learn-from-chat.spec.ts` and `gate7/u39-review.spec.ts` follow the toast.
- All my workspaces: choosing the radio is the confirmation (the hint under it says what it
  means); To review's card asks in a second dialog. The server still gets `confirm_portable`.
- A Workspace suggestion for a non-curator starts on Only in this workspace: proposing is never
  the default.
- Kind is not editable in the dialog (To review's Edit has it): changing kind changes the allowed
  scopes. Memory-check refusals show the server's message; Save anyway lives in To review
  (Open To review link in the dialog).
- The "Kaiju found N things to review" notice by the + stays (e2e and the no-candidates case).

## Open questions (for Chris or the coordinator)

- Confirm replacing the auto-open of To review with the toast (see Decisions).

## Evidence (acceptance criteria → test or command output)

- ac-1, ac-3: `apps/web/components/chat/memory-toast.test.tsx` (toast, count, first summary,
  other thread, Close/Escape; fake timers: 30 s, fade, removal, hover and focus pause, reduced
  motion; role status).
- ac-2: same file, Review now (save/portable/team/discard, propose for non-curators, refusal stays,
  empty text, Later); `apps/web/lib/chat/memory-toast.test.ts` (destinations, labels, default).
- ac-4: guide `docs/guide/memory.md#new-memories-toast`, `whats-new.md`; gate1 browser check:
  `e2e/browser/tests/learn-from-chat.spec.ts` (toast and dialog screenshots) — run by the
  coordinator after deploy. Fade is covered by the component tests.
