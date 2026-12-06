# KOBE-913: Collapse the artifact column left and the conversation right, with status glows

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-913-collapsible-columns` in `../Kaiju-wt913`
- **Depends on:** KOBE-840 (edge glow state), KOBE-202 (layout preferences)

## Plan

Pure rules in `apps/web/lib/shell/columns.ts`, state in `components/shell/column-state.tsx`
(inside the artifact panel provider), grid templates in `shell.module.css`, strips in
`components/chat/conversation-column.tsx` and `components/chat/artifact-panel.tsx`, glow CSS in
`app/chat-global.css`, flash timing in `components/shell/use-flash.ts`.

## Decisions

- **Shortcuts: Mod+Shift+, (artifact) and Mod+Shift+. (conversation), not the proposed
  Mod+Shift+[ / ].** Cmd+Shift+[ and ] switch browser tabs on macOS (Chrome, Safari, Firefox) and
  the shortcut handler already leaves Shift chords of brackets to the browser (CE23 test). Comma
  and period with Shift are the < and > keys on a US layout (left, right), free in Chrome,
  Firefox, Safari and Edge; Mod+. (Stop) is unaffected because Shift must match exactly. The
  matcher now also accepts a shifted punctuation key by its US place (`code`), since Shift
  changes the character. A test asserts no two registry keys clash.
- **Controls:** Collapse the artifact column sits at the start of the column's tab row (it folds
  left); Collapse the conversation at the end of the conversation's title line (it folds right).
  Expand: the top icon of the artifact strip, or the whole conversation strip (one button).
  Choosing a tab icon on the artifact strip expands on that tab (saved); opening a file or
  artifact expands it for this page only (unsaved, like the rail's programmatic expansions).
  Palette: the two toggle commands with state labels and a blocker.
- **Edge cases:** at most one column collapsed (collapsing one expands the other). Nothing
  collapses without an artifact column on screen (closed or hidden): the conversation can't
  collapse (no button, the key/palette say why), and if the column closes while the conversation
  is collapsed, the conversation comes back on screen (the stored choice stays and applies the
  next time something is open). Below 820 px (sheet bands and the < 768 px drawer layout) nothing
  collapses and nothing is saved.
- **Persistence:** new preference key `collapsed_columns` `{ wide?, medium? }` each
  `{ artifact?, conversation? }` (protocol strict schema, lenient reader), sent whole per change.
  "Per window band" = the two column bands (wide ≥ 1100, medium 820–1100).
- **Glow states** reuse KOBE-840's source (`lib/chat/edge-glow.ts`): new `stripStatus()` beside
  `edgeGlow()`, same guard (loaded, member can act, not in Trash), same closed-notice tracking
  (`useNoticeClosed`, shared). Waiting (approval, interrupted, paused queue) → pulsing green;
  running (a current run, or a message on its way) → steady green; failed until the notice is
  closed or the next send → red. Kaiju has no separate "question" state (KOBE-840 notes).
- **Flash:** JS-driven phases (`use-flash.ts`) so tests can count it: 2 flashes/s (≤ 3, WCAG
  2.3.1) for 3 s, then steady; once per failure (re-collapsing shows steady); reduced motion →
  steady at once, and the CSS also keeps the off half lit under reduced motion. Forced colours: a
  2 px Highlight outline. Visible icon + word on the strip, accessible name
  ("Conversation collapsed: waiting for your approval"), and a live region on the strip.
- **Colours:** new fixed tokens `--kaiju-glow-running` / `-border` (light `#15803d`, ~5:1 on
  white; dark `#4ade80`) in light and both dark blocks; red reuses `--kaiju-glow-error*`.
- **Strip width** 48 px (the collapsed rail's); `layoutAt`/`maxRailWidth` take the collapsed
  column so the rail's drag room follows.

## Guide

`getting-started/layout.md` (new section "Collapsing the columns"), `chat/composer.md` (glow
section), `reference/keyboard-shortcuts.md` (two rows), `whats-new.md` (new section + summary).

## Open questions (for Chris or the coordinator)

- The shortcut differs from the ticket's proposal (macOS clash above); confirm Mod+Shift+, / . .
- ac-5's gate1 browser check needs a deploy: `e2e/browser/tests/collapsible-columns.spec.ts`
  takes layout screenshots (light/dark) without model tokens; the glow states need a run (the
  component tests pin them), so their screenshots are for the coordinator's gate1 pass.

## Evidence (acceptance criteria → test or command output)

- ac-1/ac-2: `components/shell/collapsible-columns.test.tsx` (collapse/expand, saved per band,
  stored choice applied, full width), `lib/shell/layout.test.ts`, `lib/shell/columns.test.ts`.
- ac-3: `lib/chat/edge-glow.test.ts` (stripStatus), `components/shell/use-flash.test.ts` (fake
  timers: rate ≤ 3/s, stops, once per failure, reduced motion), `app/edge-glow.test.ts` (CSS,
  tokens, reduced motion, forced colours), states in `collapsible-columns.test.tsx`.
- ac-4: `lib/shell/shortcuts.test.ts` (keys, no clash), drawer layout case in
  `collapsible-columns.test.tsx`.
- ac-5: guide pages above; e2e spec above.
