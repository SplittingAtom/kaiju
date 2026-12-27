# KOBE-958: MWB-3 Memory Workbench UI at member, Workspace and Site level

- **Status:** merged (PR #900)
- **Branch / worktree:** `kobe-958-memory-workbench-ui` in `../Kaiju-wt958`
- **Depends on:** KOBE-956 (engine, PR #898), KOBE-957 (API, PR #899)

## Plan

Spec docs/specs/memory-workbench.md §4, §5.2, §5.3: one Workbench component in three places, the
composer, results, Details, fix in place + re-run, and "Why these memories?" from an answer; plus
the coordinator additions from the KOBE-957 review.

## Decisions

- **Component** `apps/web/components/memory/workbench/` (`workbench.tsx` state and re-run,
  `composer.tsx`, `results.tsx`, `result-parts.tsx` Notes/Recall/rendered block,
  `candidate-row.tsx`, `score-details.tsx`); API and words in `apps/web/lib/memory/workbench-api.ts`.
  Console primitives and theme tokens only; no CSS module.
- **Places:** My memory gets a third tab **Workbench** (`?tab=workbench`); Workspace console ›
  Memory gets **Workbench** for curators (`team.memory.curate`, `?tab=workbench`); Site console ›
  Memory gets **Workbench** (the page is already Site admins and Site memory stewards only).
- **Viewpoint (MW-7):** My memory sends no viewpoint (own view). Consoles: "Whose view" radios
  All members / A member (member select from `/v1/team/members`). The hidden count reads
  "3 personal memories, 1 memory from all workspaces, 2 personal notes hidden. Members see their
  own in My memory › Workbench."
- **Workspace picker:** My memory and the Workspace console preview the **active** Workspace (the
  `/v1/memory/workbench` route uses `requireTeam`, which refuses a header other than the active
  team). The Site console lists the viewer's Workspaces (not the Registry team) plus **Site layers
  only**, default the active one. Agent, project and member pickers read the active Workspace
  (GET with another team header is a `team_mismatch`), so for another Workspace at Site level only
  the all-members view without agent/project is offered, and the composer says so.
- **Agents:** `/v1/agents/runnable`; Workspace agents `scope: team`, gallery and personal agents
  `scope: site` (as `readAgentMemory` resolves them); personal agents only in My memory.
- **Start from a message (MW-9):** "Why these memories?" (`why-memories` command, brain icon) in
  an answer's action bar, own conversations only (hidden for shared threads; the server refuses
  another member's message anyway). It links to `/me/memory?tab=workbench&run=<run id>` and hands
  the message text over through `sessionStorage` (keeps a long prompt out of the address and
  history); the Workbench previews it at once. The run id comes from the answer feedback list
  (`useAnswerRunId`). The composer has no picker of past messages; its hint points at the answer
  action instead (see open questions).
- **Run recall (MW-D1):** every preview already answers `recall`; the button runs the preview and
  moves focus to the Recall section (Preview moves focus to Picked).
- **Fix in place (MW-11):** a row's **Change** loads the memory (`GET /v1/memory/semantic/items/
<scope>/<id>`) and shows the Memories tab's own `ItemRow` (Edit with tags, Pin, Archive, Policy
  for Site admins) through the same save checks; a saved change shows the Undo bar and re-runs the
  last preview. Change is offered for: own personal/portable (My memory); Workspace memories (My
  memory for curators, Workspace console); Site memories (Site console), Policy only for Site
  admins. Tags are shown in the Change view (the preview items carry no tags).
- **Coordinator additions:** (1) member view of a non-member or unknown user id now answers one
  404 `member_not_found` "That member was not found in this Workspace." (`preview.ts`; test in
  `memory-preview.db.test.ts` compares the two answers). (2) spec MW-9 line: shared views may start
  from the viewer's own message. (3) Site layers only says "Site layers only uses keyword search:
  meaning search needs a workspace." in the composer and the vector status line; spec MW-15 line
  added.

## Docs

The guide already names the console "Workbench" (`admin/admin-from-a-conversation.md`); this
change adds no guide page because the full pages are **MWB-4 (KOBE-959)**, which must cover, with
these exact labels:

- `memory.md`: section "Why did the agent get (or not get) this memory?"; My memory › **Workbench**
  tab; **Why these memories?** on an answer (own conversations; opens the Workbench started from
  that message, "Use the prompt alone" to drop it); composer fields **Prompt**, **Agent** ("No
  agent (notes and memories)"), **Project**, **Budget** ("The Site's budget", 4–16 KiB, this
  preview only), **Wait for meaning search**, **Preview**, **Run recall**; results **Picked (n)**
  with "Bytes used", **Not picked (n)** with reason chips (No word or meaning matched, Did not fit
  the budget, Switched off, Agent's Memory setting, Archived, Superseded, Dropped by the sandbox,
  Placement) and the **Reason** / **Layer** filters, **Details** (score parts, matched words,
  similarity against the best), **Notes** (sent files, the 200-line cut, topics available to
  recall), **Recall**, "Show the block as the agent gets it", "How memories are ranked"; **Change**
  on a row (fix in place, then the preview runs again); the vector status sentences; 20 previews a
  minute.
- Workspace console memory page: **Workbench** tab (Team admins, memory stewards), **Whose view**
  (All members / A member), the hidden count sentence.
- Site console memory page: **Workbench** tab, **Workspace** picker (only your Workspaces) and
  **Site layers only** (keyword search only).
- whats-new entry. Nothing for in-sandbox agents (MW-14).

## Open questions (for Chris or the coordinator)

- No in-Workbench picker of past messages (MW-9 "pick one of your own past messages"); the entry
  is "Why these memories?" on an answer. A picker needs a "my recent messages" list API.
- My memory previews the active Workspace only (spec §5.2 says a Workspace picker); switching
  Workspaces is the app's own switcher. A picker would need the route to take a team other than
  the active one.
- Site console agent/project/member pickers work for the active Workspace only (same reason).

## Evidence (acceptance criteria → test or command output)

- ac-1: `apps/web/components/memory/workbench/workbench.test.tsx` (My memory own view, no
  viewpoint, personal agents; Workspace console curators only, viewpoint toggle, hidden count;
  Site console Workspace picker, another Workspace, Site layers only keyword note).
- ac-2: same file, "fixes a Workspace memory in place and runs the preview again" (Pin → second
  preview with the same body) and the Change rights per place (Site steward vs Policy, Workspace
  console vs Site memories and Policy).
- ac-3: same file, axe check (WCAG 2.1 A/AA, contrast off as elsewhere); `lib/memory/workbench-api.test.ts`;
  `components/chat/why-memories.test.tsx`.
- Server: `services/server` DB tests memory-preview, workbench routes, admin MCP preview: 31 passed.

## Review fixes (PR #900)

- Focus after a change, Undo or re-run: the changed memory's row (`data-workbench-item`,
  focusable) if still shown, else the Picked heading.
- While a preview re-runs: results region `aria-busy`, dimmed, inside a disabled fieldset (rows,
  filters, Change, the editor and Undo are off until the answer arrives).
- "Why these memories?" after a reload (no stashed text): "Your message couldn't be loaded; type a
  prompt or run without one", no automatic preview.
- Empty prompt: the error focuses the prompt.
- 429: the UI shows the server's own sentence (KOBE-813 convention); the route test and the web test
  assert the text.
