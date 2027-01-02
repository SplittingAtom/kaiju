# KOBE-1214: the chat's start-up, found by the browser checks

- **Branch / worktree:** `kobe-1214-chat-start` in `../Kaiju-wt1214b`, on `d6b4e51f8` (the first release)
- **Spec:** `shared-folders-chat.spec.ts`; its expectations were right in all three cases.

None of these came with the release: each web test fails on the web code of `547fa4aac` too, the build before it
(run with the release's shared packages).

1. **A test chat beside the chat stayed on "Opening the conversation…".** A conversation opened by its address was
   marked as opening (KOBE-866) and the mark was only ended by switches the runtime made itself. The main pane
   ignores it once a conversation shows; a skill's or an agent's test chat in the canvas is a new conversation under
   the same providers and waited forever. `usePaneRuntime` now ends the wait when the runtime shows that thread.
   Test: `chat/test-chat-beside-opened.test.tsx`, both test chats.
2. **Edit beside chat showed no builder when the chat was on a new conversation.** The address names the next
   conversation a render before the runtime shows it, so `useCanvasTabs` took it for the new one that had just got
   its id, kept that one's tabs and wrote them over the remembered ones. The same happened on choosing any existing
   conversation from the list: it lost its tabs, or got the new conversation's. `usePaneArtifacts` now names the
   conversation only when the runtime is on that thread, or the thread was made of this pane's own draft
   (`NewDraftStore.became`: the address is ahead of the runtime there too, and the tabs must stay). Tests: two in `chat/agent-builder-column.test.tsx`.
3. **Close on a page opened by its address could lead to a new conversation.** Pressed before the Workspace was
   read, `lastThreadHref` had no team to compare and answered `/`. While the team is being read it now gives the
   remembered thread; another team's ends in the notice of KOBE-933.
   Tests: `shell/workspace-panel.test.tsx`, `lib/shell/last-thread.test.ts`.

4. **Open beside chat sometimes showed no builder** (one browser run in three; branch `kobe-1214-beside-chat`). The
   request is a window event, and on a page opened by its address the click can come before the chat under it is
   mounted: nobody heard it. Skills, agents, notes and "Show in Files" now use `lib/shell/window-request.ts`, which
   keeps a request up to 60 seconds for the first listener, as Edit beside chat already did. Also, `useCanvasTabs`
   read the stored tabs again when the thread's conversation came on screen and lost a tab opened in that very
   render. Both fail on `d6b4e51f8` too. Tests: `chat/open-beside-early.test.tsx` (each kind, over an existing and a
   new conversation), `shell/workspace-panel.test.tsx`, `chat/use-canvas-tabs.test.ts`. Release note: `chat-start-fixes` covers it.
   File, app and proposal tabs are opened from inside the mounted chat, so only the second fault could reach them.

**CI, 2027-01-02:** two web tests failed once each, in different runs.

- `files/direct-editor.test.tsx` ("what is typed while a save or a Replace runs stays a draft", in the merge queue run of
  #1214): the fake server set the file, awaited its hash and only then recorded the version, so a test could see one
  without the other. `fake/direct-saves.ts` now changes both at once.
- `chat/approvals.test.tsx` ("the input shown is the input the server stored ..."): no receipt within 5 s of Allow. Passed 22
  times in a row locally; cause not found, the log cuts the page off before the card. Look again if it returns.

**Guide:** no change; it already describes all three as they work now.

## Evidence

Full web suite, types, lint, formatting and the guide's tests (release notes). Not run: the browser spec, which
needs a deployment; the page size budget (a few lines in chunks that were there already).
