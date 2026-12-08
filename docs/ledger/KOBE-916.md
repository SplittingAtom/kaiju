# KOBE-916: Split conversations SC-A: pane foundation

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** in review (PR #861)
- **Branch / worktree:** `kobe-916-split-pane-foundation` in `../Kaiju-wt916`
- **Depends on:** KOBE-913 (collapsible columns), KOBE-933 (thread-not-found, `replace`)
- **Spec:** `docs/specs/split-conversations.md` (PR #840), decisions SC-1..SC-9 (Chris)

## Plan (SC-A only)

1. Pane model: the conversation column holds one or two panes; the second is
   `components/chat/chat-pane.tsx` `SecondPane`, with its own `useKaijuRuntime` (own thread-list
   adapter), `AssistantRuntimeProvider` and per-conversation providers (`ConversationProviders`:
   on-screen and opening contexts, usage, blocked answers, feedback, team models, markers, apps),
   its own Conversation tree host and not-found notice. The first pane's stack still wraps the
   whole workspace (rail, Threads panel, artifact column read it).
2. Focused-pane routing: command bindings get scopes (`lib/shell/command-bindings.ts`,
   `CommandScope` in `components/shell/command-bindings.tsx`). A pane's publishers bind in its
   scope; listings outside panes (palette, shortcuts, rail) see unscoped + the focused pane's;
   a pane's own `/` menu sees its own. New conversation and previous/next conversation moved
   from `AppCommands` to `PaneCommands` (one per pane). The rail's New conversation runs the
   focused second pane's binding (SC-7). Palette and search "open thread" open in the focused pane.
3. On screen: `ThreadActivityStore.setOnScreen()` takes up to two threads (`onScreenIds()`,
   `isOnScreen()`); neither becomes unread; Next new activity skips both.
4. Address: `useThreadUrls()` (replaces `useThreadUrl`) holds `?thread` and `?thread2`; Back
   closes the second pane before it changes the first (`afterPop`); the Threads panel keeps
   `thread2`; the second pane's thread opened in the first closes the second.
5. Flag: `localStorage["kaiju.splitConversations"] = "on"` (`lib/chat/split-flag.ts`); off,
   `?thread2` is neither read nor written. Stacked only (second pane below, `border-t`).

## Decisions

- assistant-ui refuses a `useRemoteThreadListRuntime` inside another's provider (it checks
  `useAui().threadListItem`), so `SecondPane` makes its runtime under
  `<AuiProvider extends={null} config={AuiConfig({})}>`; React contexts of the workspace still
  reach it.
- Second pane state is `string | null | undefined`: undefined = no second pane, null = a new
  conversation in it (not in the address; a refresh closes it). A second thread not found
  (KOBE-933) leaves a new conversation in that pane with the notice, address replaced without
  `thread2`.
- Per-pane element ids (`components/chat/pane-context.tsx`): `kaiju-composer`,
  `kaiju-composer-hint`, `kaiju-thread-title` get `-2` in the second pane; the shortcut layer
  recognises either composer (`isComposerInput`).
- The second pane's composer does not take the focus on load; its header has no Collapse
  button (per-pane collapse is SC-C).

## Review fixes (coordinator, PR #861)

1. Workspace switch drops `thread2` as well as `thread` (`addressAfterSwitch`).
2. One view per thread: `paneForThread()` (`lib/chat/panes.ts`). A thread already on screen
   focuses its pane rather than opening twice (palette, search, links in a pane). `setSecond`
   ignores the first pane's thread, and previous/next conversation skip the other pane's thread.
   The first pane opening the second's thread still closes the second (rail rows).
3. Each pane has its own new-conversation draft key (`newDraftKey`: `new`, `new-2`) for
   attachments, mentions, skill picks, app items and page picks (runtime `newDraft` option,
   composer, steer, app composer). Draft project, model and agent stay per session (SC-B).
4. The focused pane goes back to the first pane when the split closes.
5. `useThreadUrls`' pathname effect skips `setPanes` when nothing changed.

## Seams for later tickets

- **SC-B (KOBE-917):** layout (side by side, dividers, 1280 px rule), open in split (menus,
  palette, drag), close (×), saved preferences, below-820 switcher, focus ring styling (hook:
  `data-kaiju-pane-focused` on the focused pane's frame, only while split). "New conversation in
  split" = `setSecond(null)` in `ChatWorkspace`. Draft state (project, model, agent) is per
  session, so two new-conversation drafts share it: decide there.
- **SC-C (KOBE-918):** per-pane collapse: reuse `ConversationStrip` (`gauge` slot, `controls`
  id) with `useStripStatus` of the pane's extras; `ConversationColumn` collapses the column only.
- **SC-D (KOBE-919):** shortcuts to switch focus, announcements naming the conversation, region
  names per pane, Threads panel markers (`session.activity.onScreenIds()`), guide pages.
  Still first-pane only: `getElementById("kaiju-composer")` in `memory-toast.tsx`,
  `memory-review-dialog.tsx`, `compact-now.tsx`; the `/tree` route and `TreeCommands`; the
  artifact column's per-thread state (`ArtifactPanelProvider threadId`); `ContextViewerHost`.
- The second pane's thread list is a second `GET /v1/threads` and is re-read on create/retitle
  (titles); only while a second pane is open.

## User-facing docs

None in this PR: SC-A is behind a flag with no way to open a split but the address, so nothing a
member sees changes. The guide (layout.md, "Two conversations at once", For agents) comes with
SC-D (KOBE-919), as the spec's build order says.

## Open questions (for Chris or the coordinator)

- None blocking.

## Evidence (acceptance criteria → test or command output)

- ac-1: `apps/web/components/chat/split-panes.test.tsx` "each pane shows its own thread, and a
  message sent in one runs only there"; flag off ignores `thread2`; second thread not found.
- ac-2: same file, "New conversation (Mod+Shift+O) replaces the focused pane only (SC-7)",
  "Stop (Mod+.) stops the focused pane's run, not the other's";
  `lib/shell/command-bindings.test.ts` "scoped sources".
- Review fixes: `split-panes.test.tsx` "review fixes"; `lib/chat/panes.test.ts`;
  `use-thread-url.test.ts` (`useThreadUrls`); `lib/shell/workspace-switch.test.ts`.
- ac-3: same file, "both threads are on screen", "a refresh reopens the split; Back closes the
  second pane before it changes the first"; `lib/chat/thread-activity.test.ts` (two on screen,
  next activity); `lib/chat/use-thread-url.test.ts` (`afterPop`, `secondThreadFromUrl`).
