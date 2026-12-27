# Split conversations: two conversations in the conversation column

> **Build status (KOBE-1051 review, 2026-12-26): Implemented.**
>
> - **Built by:** KOBE-916..919 (SC-A..SC-D), follow-ups KOBE-940, 947; PRs #861, #862, #867, #871, #874, #875, #885, #897.
> - **Diverged from this spec:** none recorded in the ledgers.
> - **Decisions changed later:** KOBE-947: a new conversation inherits the other pane's open artifacts.
> - **Open:** none.
>
> This block is the review record; the text below is the spec as agreed and is not rewritten.

Status: approved (2026-12-06), requested by Chris. Decisions marked **SC-n (Chris)** are his,
including the answers to the open questions (section 7, SC-6..SC-9).

## 1. Goal

A member can keep two conversations on screen at once in the conversation column, for example a
long-running analysis in one and a quick question in the other, and watch both runs, answer both
approvals and send to either without switching threads.

## 2. What Chris asked for (2026-12-06)

- **SC-1 (Chris)** The conversation column can be divided to show two different conversations.
- **SC-2 (Chris)** By default the two split the column **stacked**, one above the other.
- **SC-3 (Chris)** When the artifact column is closed or collapsed (KOBE-913), the two can sit
  **side by side**.
- **SC-4 (Chris)** When one conversation is collapsed to the right, the other takes the **full
  height** of the conversation column.
- **SC-5 (Chris)** When both are collapsed, their strips **stack on the right side**, each with a
  button that opens its conversation.

## 3. Today (what the design builds on)

- `apps/web/components/chat/chat-workspace.tsx` holds **one** conversation: one
  `useKaijuRuntime(...)` (assistant-ui `AssistantRuntimeProvider`), one `threadId` from the address
  (`?thread=<id>`, `lib/chat/use-thread-url.ts`), and per-conversation providers around it
  (answer feedback, markers, usage, thread apps, blocked answers, detail, team models).
- `ChatSession` (`lib/chat/session.ts`) is per member and team; `session.activity.setOnScreen()`
  marks the one thread on screen (it drives unread state, KOBE-453).
- Commands and shortcuts (`components/shell/command-bindings`, `app-commands.tsx`) act on "the"
  conversation (Stop Mod+., `/model`, slash commands, edit last, Learn, export).
- The edge glow (KOBE-840) and the collapsed-strip status (KOBE-913, `stripStatus()` beside
  `edgeGlow()` in `lib/chat/edge-glow.ts`) read one thread's state.
- The artifact column (`artifact-state`) is workspace-wide: tabs for files, artifacts, previews,
  app frames, opened from any conversation.
- KOBE-913 (PR #839) adds collapsing the artifact column (left strip) and the conversation column
  (right strip), one at a time, with saved `collapsed_columns` preferences per window band.

## 4. Proposed design

### 4.1 Panes

The conversation column holds one or two **panes**. Each pane is a full conversation: its own
runtime, providers, title line, steering panel, composer, toasts (memory toast KOBE-900), Smart
Starter chips, follow-ups, edge glow and collapsed strip. Two at most.

- **Open in split**: a thread's ⋯ menu in the Threads panel, the conversation title menu, and a
  palette command; dragging a thread from the Threads panel onto the column's lower (stacked) or
  right (side by side) half. "New conversation in split" starts an empty second pane.
- **Close pane**: an × on the pane's title line; the remaining pane fills the column.
- **The focused pane** is the one the member last clicked or typed in (a visible focus ring on
  its edge). Global commands (Stop, `/model`, slash commands, edit last, Learn, export, shortcuts)
  act on the focused pane. Each pane's own buttons act on that pane.

### 4.2 Arrangement (SC-2..SC-5)

| Artifact column     | Panes on screen     | Arrangement                                                                         |
| ------------------- | ------------------- | ----------------------------------------------------------------------------------- |
| open                | 2                   | stacked (top / bottom), divider draggable, default 50/50                            |
| closed or collapsed | 2                   | side by side (left / right), divider draggable                                      |
| any                 | 1 open, 1 collapsed | the open pane takes the full height; the collapsed one is a strip on the right edge |
| any                 | 2 collapsed         | two strips stacked on the right edge, each with its open button and status glow     |

- A pane collapses to the right like the KOBE-913 conversation strip and shows the same glows
  (steady green running, pulsing green waiting, flashing red failed).
- With both panes collapsed, the artifact column takes the full width (as KOBE-913 does for one).
- KOBE-913's "only one column collapsed at a time" rule becomes: the artifact column, or one or
  both panes; collapsing the artifact column while both panes are collapsed opens the focused pane.
- Below 820 px (KOBE-913's limit) there is no split: one pane on screen, a switcher in the title
  line to swap to the other.

### 4.3 Address, history and preferences

- The address names both: `?thread=<a>&thread2=<b>`; a link or refresh reopens the split; Back
  closes the second pane before it changes the first.
- Saved per member and window band (extending `collapsed_columns`): stacked/side-by-side choice
  when both are possible, divider positions, which panes are collapsed.

### 4.4 Activity, unread and notifications

- `setOnScreen` takes a set of up to two threads: both visible panes count as seen (KOBE-453);
  a collapsed pane does not count as seen.
- The Threads panel marks both on-screen threads (KOBE-915's dots skip them).
- The tab title prefix (running / waiting) covers both panes.

### 4.5 Server and limits

- Nothing new on the server for viewing: each pane streams its own thread as today.
- Two runs at once by one member already happen with two browser tabs; the existing per-member
  and per-team concurrency, budget and sandbox limits apply unchanged. A refusal shows in the
  pane that tried.
- The sandbox is per thread (and per member's Scratchspace): two panes on two threads may wake
  two sandboxes.

### 4.6 Accessibility and keyboard

- Each pane is a region named after its conversation ("Conversation: Quarterly report").
- Shortcuts: switch focus between panes (proposal Mod+Alt+1 / Mod+Alt+2), open in split, close
  pane, collapse/expand each pane; checked against the existing shortcut clash test.
- Announcements (approvals, failures) say which conversation they belong to.

## 5. Out of scope (first version)

- More than two panes; splitting the artifact column; two panes on a phone at once.
- Linking panes (sending one conversation's answer into the other) beyond the existing drag of
  files and mentions.

## 6. Build order (tickets after Chris answers section 7)

1. **SC-A Panes foundation**: a pane model in the chat workspace (one runtime and provider stack per
   pane), focused-pane command routing, `setOnScreen` for two threads, address `thread2`. No new
   layout yet beyond stacked (behind a flag until SC-B).
2. **SC-B Layout**: stacked and side-by-side arrangements with draggable dividers, open in split
   (menus, palette, drag), close pane, saved preferences, below-820 switcher.
3. **SC-C Collapse**: per-pane collapse to the right with KOBE-913 glows, both-collapsed stacked
   strips, interplay with the artifact column collapse.
4. **SC-D Polish and docs**: shortcuts and announcements, Threads panel markers, guide pages
   (layout.md, a new "Two conversations at once" section), whats-new, e2e browser spec.

## 7. Decisions on the open questions (Chris, 2026-12-06)

- **SC-6 (Chris)** With both arrangements possible (artifact column closed or collapsed), two panes
  start **side by side when the window is at least 1,280 px wide** and stacked below that; the
  member can switch either way.
- **SC-7 (Chris)** **New conversation** (and Ctrl/Cmd+Shift+O) **replaces the focused pane**; a
  separate **New conversation in split** starts one in the second pane.
- **SC-8 (Chris)** Both panes may run at once: **no new limit**; the existing per-member, per-team,
  budget and sandbox limits apply and a refusal shows in the pane that tried.
- **SC-9 (Chris)** The address names both conversations (`?thread=<a>&thread2=<b>`): refresh and
  links reopen the split; Back closes the second pane first.
