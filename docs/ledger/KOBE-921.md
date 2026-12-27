# KOBE-921: Column collapse buttons on the outer edges; context gauge on the collapsed strip

- **Status:** merged (PR #848); earlier: in review (PR shared with KOBE-920)
- **Branch / worktree:** `kobe-920-921-diffs-tab-collapse-edges` in `../Kaiju-wt920`
- **Depends on:** KOBE-913 (PR #839)

## Plan

1. `artifact-panel.tsx`: the `collapse-artifacts` IconAction moves after the tab strip (right end).
2. `thread-view.tsx`: `CollapseConversationButton` is the header's first child (no `ms-auto`).
3. `ConversationStrip` moves to its own file, `components/chat/conversation-strip.tsx`, with a
   `gauge` slot and a `controls` id, so split conversations (KOBE-916..919) can reuse it. The
   column passes `<ThreadContextGauge orientation="vertical" />`, rendered in a sibling `div`
   after the strip's button.
4. `ContextGauge` gains `orientation` (`"vertical"`): tall bar, fill height from the bottom, the
   same `gaugeLevel` levels, `role=meter` + `aria-valuetext`, the same tooltip (side left), no
   Compact now; without a window the count is written down the strip ("tokens" screen-reader only).

## Decisions

- The glow attributes (`data-kaiju-strip-glow`, `data-flash`) moved from the strip's button to the
  strip container so the ring wraps the gauge too; CSS selectors are element-agnostic
  (`app/edge-glow.test.ts` unchanged), the component test's `glow()` reads the container.
- `compact-now.tsx` fallback focus now picks the first `[data-context-gauge]` not inside a
  `[hidden]` element (the strip's while collapsed), instead of relying on DOM order.
- The strip gauge offers no Compact now (a 48 px strip; Compact stays in the conversation).

## Open questions (for Chris or the coordinator)

- ac-4 browser check on gate1 (light/dark, 1440) needs a deploy of this branch; not run by the
  ticket agent. `e2e/browser/tests/collapsible-columns.spec.ts` uses a thread without model calls,
  so it shows no gauge; check by hand on a thread with usage.

## Evidence (acceptance criteria → test or command output)

- **ac-1** `components/shell/collapsible-columns.test.tsx` (KOBE-921 position tests; shortcut and
  focus tests unchanged and green).
- **ac-2** `components/shell/strip-context-gauge.test.tsx`: vertical meter at the strip bottom,
  levels ok/warn/full, fill height, live update during a run.
- **ac-3** same file: hover tooltip text, click and Enter open the Context dialog with the column
  still collapsed, no interactive element inside the strip button, compact-now's lookup finds the
  strip gauge; token-count form without a window.
- **ac-4** unit tests above; guide `docs/guide/getting-started/layout.md`,
  `docs/guide/chat/context-panel.md`, `docs/guide/whats-new.md`. Browser check: open (above).
