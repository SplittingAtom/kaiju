# KOBE-866: Composer of a thread opened by URL acts on the new-conversation draft until the thread opens

- **Status:** in review
- **Branch / worktree:** `group-180-kobe-866-url-draft` in `../Kobe-g180`
- **Found in:** KOBE-822 review M2 (`docs/ledger/KOBE-822.md`, "Follow-up")
- **Migrations / endpoints:** none.

## Acceptance criteria

- **ac-1 Nothing typed, dropped or picked is lost or misplaced.** While a thread opened by its
  address (`/?thread=<id>`, a link or a reload) is loading, the composer is visibly not ready and
  takes nothing; once the thread is on screen the real composer replaces it. See Decisions.
- **ac-2 Web test.** `apps/web/components/chat/composer-opening-thread.test.tsx` holds every
  `GET /v1/threads*` until released, so the thread stays "opening" as on a slow link, and pins:
  the input is disabled with "Opening the conversation…" and `aria-busy`, typing puts nothing in,
  no model picker is reachable; a Lakehouse item dropped on it is taken (no browser text
  insertion, no file navigation) and refused with a note; a Files row dragged onto it is refused
  the same way, and the row menu's **Mention in message** answers with a note in the Files panel;
  after the thread opens, the thread's composer is empty and, after **New conversation**, the
  new-conversation draft holds no text, item chips or mentions. A fourth test pins that an address
  naming a thread that cannot be read (404) gives the composer back. Three of the four fail with
  the fix disabled (checked).
- **ac-3 Checked on the test install with throttling.** For the coordinator; see Browser check.

## Decisions

- **Disable, not hold.** The two options were (a) key the composer's input to the address's thread
  id while it loads, or (b) show it as not ready. (a) is not robust: the chips and mentions live in
  session stores keyed by draft and could be re-keyed, but the text lives in assistant-ui's
  composer state of the runtime's _new_ thread, the model picker writes the session's new-draft
  model (`setDraftModel`) and the Thinking/Agent selectors likewise; each would need its own
  pending-thread path, and the first-send path (`setNextTitle`, `initialize`) would have to be
  kept from creating a thread. (b) is one switch: while opening, `Composer` renders
  `ComposerOpening` (`apps/web/components/chat/composer-opening.tsx`) instead of the input, toolbar
  and selectors, so no draft writer is mounted at all. The window is short (about 250 ms on a LAN,
  seconds on Slow 4G), so losing the ability to type in it costs little.
- **What "opening" means.** `useThreadOpening()` (`thread-on-screen.ts`): the chat app asked for a
  thread (new `ThreadOpeningContext`, the workspace's controlled `threadId`) and the runtime's
  `threadListItem.remoteId` is still undefined. Only the undefined case is guarded: that is the
  case where the composer would write the new-conversation draft. Switching from thread A to B
  keeps A's composer for the moment A is still on screen, which writes A's own draft (nothing
  lost, unchanged).
- **Only address-driven switches are awaited.** assistant-ui calls `onThreadIdChange` a render or
  two before its own state names the thread it switched to (a row chosen in the Threads panel, a
  first send creating the thread). Those switches are already done, so the workspace remembers the
  id the runtime reported (`switchedTo`) and does not treat it as opening; otherwise the composer
  flashed the opening box and lost the KOBE-840 focus (caught by `composer-focus.test.tsx`).
  Changes from the address (a link, reload, Back/Forward, the bell, a search hit or the palette)
  are awaited; `switchedTo` is cleared when the address asks for another thread.
- **A thread that cannot be read does not lock the composer.** The adapter's `fetch` reports a
  failure (`onFetchFailed`, new option of `createThreadListAdapter`); the workspace then stops
  awaiting that id, and the new conversation is usable again (as before, under the "No thread with
  that id." notice). No timeout: on a slow link a timer would reopen the bug.
- **Other draft writers covered.** The drop targets (Files rows, Lakehouse/app items, computer
  files, an app frame's pointer drag) only exist in the real composer, so none is listening; the
  opening box takes `dragover`/`drop` itself so the browser neither inserts a drag's text nor opens
  a dropped file, and shows "The conversation is still opening: drop it again once it shows.".
  The Files rail's **Mention in message** goes through `session.composerMentions`: the opening box
  listens and answers with its own refusal. A rail picker's insert into the new-conversation
  draft (`useAppComposer` with `newConversation`) is refused while opening.
- **Tests.** The shared `composer()` helper (`components/chat/testing.tsx`) now waits for an
  enabled composer. Many tests opened a thread by address and typed straight away; before this fix
  that typing could land in the new conversation's draft (the same bug), now it waits.
- **Docs.** `docs/guide/chat/composer.md` ("Send a message") says the box reads "Opening the
  conversation…" and refuses input until a linked conversation has loaded. No "For agents" change:
  agents in the sandbox never see the composer.

## Browser check (ac-3, coordinator on the test install)

1. Sign in as the owner, open a thread with a long history and copy its address (`/?thread=<id>`).
   Make sure the New conversation draft is empty (open New conversation, clear it).
2. DevTools > Network: throttling **Slow 4G**, Disable cache on. Reload the thread's address.
3. As soon as the composer shows: it is greyed, reads "Opening the conversation…", has no + menu,
   model picker or send button, and typing does nothing.
4. Drag a file from the Files tree onto it: a note "The conversation is still opening: drop it
   again once it shows." appears and nothing is added. From the file's ⋯ menu choose
   **Mention in message**: the Files panel shows "The conversation is still opening: mention the
   file again once it shows.". If a Lakehouse Picker is set up, drag an item onto it too: refused
   the same way.
5. When the messages appear, the normal composer replaces the box, empty, with the thread's own
   model on the line below; dropping the file now gives its chip.
6. Click **New conversation**: its draft is empty (no text, chips, mentions) and its model is
   the one it had before step 2.
7. Reload `/?thread=00000000-0000-4000-8000-000000000000` (an id that doesn't exist): "No thread
   with that id." shows and the composer becomes usable (a new conversation).

## Evidence

- `pnpm --filter @kaiju/web exec vitest run components/chat/composer-opening-thread.test.tsx`: 4 passed.
- Web suite (`pnpm --filter @kaiju/web exec vitest run`): 496 files, 4593 tests passed.
- `tsc --noEmit` (apps/web), eslint and prettier on the changed areas: clean.
