# KOBE-919: Split conversations SC-D: shortcuts, Threads panel markers, guide

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PRs #871, #874)
- **Branch / worktree:** `kobe-919-split-d` in `../Kaiju-wt919` (stacked on `kobe-918-split-c`)
- **Depends on:** KOBE-918 (collapse, #867), KOBE-917 (layout, #862)

## Plan

Spec `docs/specs/split-conversations.md` §4.4 and §4.6. Pure rules in `lib/chat/split-screen.ts`
(`notSeen`, `splitDocumentTitle`, `paneAnnouncement`); keys in `lib/shell/commands.ts` +
`lib/shell/shortcuts.ts`, bound in `components/chat/split-controls.tsx` (`paneKeyBindings`);
seen in `components/chat/on-screen-threads.tsx`; tab title in `pane-titles.tsx`; announcements
in `pane-announcer.tsx` and `run-notices.tsx`; Threads panel marks in `thread-item.tsx`.

## Decisions

- **Seen (coordinator, carried from 918):** a collapsed pane does not count as seen, and the same
  now holds for the collapsed conversation column (KOBE-913) and, below 820 px, the pane the
  switcher hides. `ThreadActivityStore.setOnScreen(threads, notSeen)` keeps `onScreenIds` (one
  view per thread: Mod+[ / ], palette and Next new activity still skip both) apart from the new
  seen set that clears and blocks unread. A collapsed pane's thread can therefore show the red
  KOBE-915 dot; opening it clears it.
- **Keys:** Mod+Alt chords, so none takes a browser key or one of ours (the spec's Mod+Alt+1/2
  proposal): Mod+Alt+1 / 2 go to that pane's message box (a collapsed pane opens first),
  Mod+Alt+\ opens the palette at Open in split's choices, Mod+Alt+X closes the focused pane,
  Mod+Alt+. collapses / opens the focused pane. Avoided Mod+Alt+F/G (code editor), Cmd+Opt+W
  (browser: close tabs), Mod+Alt+I/J/U/C (devtools). With one conversation the keys that need a
  split do nothing at all (no notice, no `preventDefault`: `MenuBinding.quietKeyWhenBlocked`);
  Mod+Alt+\ opens a split. The palette still lists them with the reason.
- **AltGr (review HIGH):** a press with `getModifierState("AltGraph")` (outside macOS) is never a
  Mod+Alt shortcut, and in a text field a Ctrl+Alt press that typed a printable character other
  than the key's (`altGrTyping`) is typing (Polish AltGr+X `ź`, AltGr+2 `~`).
- **Announcer (review MEDIUM):** the text is fixed when announced (title and split read then), so
  opening or closing a split re-announces nothing.
- Tab title: each title cut to 40 characters with an ellipsis while two are shown.
- Review LOW (aria-current): it is set on the same row element as the runtime's own
  `aria-current` (`ThreadListItemPrimitive.Root`), never on the `li`, so it is not doubled.
- The matcher now takes Alt: Alt must match exactly (the twelve still refuse it), and an Alt
  chord matches by the key's US place (`code`): Option on a Mac and AltGr type other characters.
  `Digit0-9` and `Backslash` were added to the physical keys. The clash test also covers the code
  editor's keys (`EDITOR_KEYS`).
- A shortcut on an action with choices and no `onSelect` opens the palette at those choices
  (`openPaletteChoices`, a document event the palette listens for).
- Sheet: a new **Two conversations** section (`SPLIT_SHORTCUTS`); `collapse-pane` is now listed
  in the palette (it has a key; `palette.test.ts` updated).
- **Announcements:** with two panes the pane's polite live region prefixes the title
  ("Quick question: The run failed."); a run that starts waiting for an approval is announced
  once per run in a split only (one conversation: unchanged); the failed / budget-stopped alerts
  get an sr-only "<title>: " prefix in a split.
- **Threads panel:** rows of both on-screen threads get `data-kaiju-on-screen` (1 / 2), the
  highlighted style, `aria-current`, a visible "1"/"2" mark and "On screen, conversation N of 2"
  in the trigger's description. One conversation: unchanged (assistant-ui's `data-active`).
- **Tab title:** panes report their titles to `PaneTitlesProvider`, which sets
  "First | Second · Kaiju" (no longer two hooks stacking titles in effect order). The hidden-tab
  prefix (KOBE-301) already covered every held thread, the second pane's included.

## Docs

- `getting-started/layout.md` "Two conversations at once": keys, announcements, marks, tab title,
  seen rule; `reference/keyboard-shortcuts.md` new "Two conversations" table;
  `chat/threads-panel.md` row marks and the collapsed exception; `whats-new.md` entry + summary.
  No "For agents" change: member UI only.

## Open questions (for Chris or the coordinator)

- None blocking. The keys are Mod+Alt chords; on some AltGr layouts (Polish, German) Ctrl+Alt is
  AltGr, but matching by physical key keeps them working; Chris may prefer other letters.

## Evidence (acceptance criteria → test or command output)

- ac-1: `apps/web/lib/shell/shortcuts.test.ts` (clash incl. editor keys, Mod+Alt by place, Mac
  Option characters); `components/chat/split-keys.test.tsx` "the split's keys (ac-1)" and
  "announcements name the conversation (ac-1)" (approval waiting, failure, one-pane unchanged).
- ac-2: `split-keys.test.tsx` "the Threads panel and the tab's title (ac-2)" and "a collapsed pane
  is not seen"; `lib/chat/split-screen.test.ts`; `lib/chat/thread-activity.test.ts`.
- ac-3: guide pages above; e2e `e2e/browser/tests/split-conversations.spec.ts` "keys move
  between, collapse and close the panes" (no model tokens; gate1 run by the coordinator).
