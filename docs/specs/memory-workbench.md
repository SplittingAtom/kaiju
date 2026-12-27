# Memory Workbench: see and debug which memories an agent gets

> **Build status (KOBE-1051 review, 2026-12-26): Implemented.**
>
> - **Built by:** KOBE-956..959 (MWB-1..MWB-4), review fix KOBE-1095; PRs #898..#902, #1058.
> - **Diverged from this spec:** KOBE-956: MW-15 (Site layers only, without a Workspace) is not in the engine, which needs a Workspace for `withTeam()`.
> - **Open:** the umbrella KOBE-955 is still backlog in Hadron although its four parts are done. The status line below (awaiting approval) is out of date.
>
> This block is the review record; the text below is the spec as agreed and is not rewritten.

Status: decisions answered (2026-12-09), awaiting approval; requested by Chris (KOBE-955). Decisions marked **MW-n (Chris)** are
his (MW-7..MW-16 answered one at a time on 2026-12-09); MW-Dn are coordinator defaults.

## 1. Goal

A tool for members and admins to see which memories an agent will get, at the personal, Workspace
and Site level, and to debug the two failures people report: **the wrong memory shows up** and **a
memory that should have been picked is not**. It covers all of Memory (notes and memories), not
only the semantic memory items.

## 2. What Chris asked for (2026-12-09)

- **MW-1 (Chris)** A Memory Workbench at three levels: the member (My memory), the Workspace
  (Workspace console) and the Site (Site console).
- **MW-2 (Chris)** It shows what the memories will be at each level.
- **MW-3 (Chris)** A toggle between what memories **one member** would see and what memories **all
  members** would see.
- **MW-4 (Chris)** Because the memories given to the agent depend on the prompt, a **composer**:
  type a prompt and see which memories are picked.
- **MW-5 (Chris)** It is for Memory as a whole (notes and memories), not only semantic memory.
- **MW-6 (Chris)** The goal is debugging: wrong memories showing up, or memories not selected.

## 3. Today (what the design builds on)

Memory has two systems (guide: `docs/guide/memory.md`).

**Notes.** `MEMORY.md` plus `topics/*.md` per scope (`memory_docs`, scope `user` or `project`).
A run gets each scope's `MEMORY.md`, cut at 200 lines (`buildRunMemory`,
`services/server/src/memory/agent.ts`). Topics are read on demand by the agent (`recall`).

**Memories** (semantic memory items): scopes `user` (a person in one Workspace), `portable` (a
person's preferences across Workspaces), `team` (the Workspace), `site`, plus Site **Policy**
(`policy=true`, at most 25 rules / 2 KiB). Kinds: preference, fact, convention, definition,
decision. Status active / archived / superseded; pinned flag; tags.

**What a run gets, per message** (each message is its own run):

1. The agent version's Memory setting (`agents/run-memory.ts`): `all` = notes + memories;
   `notes_only` = notes + Policy; `off` = Policy only. Test chats and evals get no memories.
2. Query text (`readQueryContext`, `memory/items/run-memory.ts`): the message, thread title, the
   previous 2 user messages on the branch, agent and project names (cap 4000 chars / 64 words);
   trigram on the message only (500 chars); items given to the previous run are "sticky".
3. Candidates (`laneQuery`): active, current version, up to 64 per lane, lanes allowed by the
   Workspace/Site switches; personal lanes only for the runner.
4. Vector leg (`vector-leg.ts`): up to 32 nearest per lane under the stored vector model; a 45 ms
   budget, else keywords only; no model or no pgvector → keywords only.
5. Ranking (`select.ts`, pure): `ts_rank_cd + 0.3·trigram + 0.1·recency(180 d) + 2·vectorScore`,
   +0.5 person-lane preference, +0.2 sticky; vectorScore relative to the best match (band 0.1).
   Eligible if pinned, keyword match, person-lane preference, or among the 8 nearest within band.
6. Budget (`selectRunMemory`, pure): Policy first, then pinned, then a 1 KiB floor per lane (user,
   portable, team, site), then by score; at most 100 items, 4–16 KiB (8 KiB default); items are
   never cut; `omitted_count` = eligible but did not fit. The sandbox may drop more at its own cap.

The agent can also call `recall({query})` (same scoring minus pinned, preference bonus and sticky;
up to 8 memories) and `show_memory_item`.

**What is recorded:** only which item versions each run got (`run_memory_items`,
`run_portable_memory_items`, `run_site_memory_items`). Not scores, eligibility, the query text,
whether vectors were used, or `omitted_count`. `recall` writes no record. So today nobody can tell
why a memory was or was not picked.

**Existing UI:** My memory (Memories, Notes, To review, "How your memories are used"); Workspace
console Memory (Memories, Proposals, To the Site, Quality, Import/export, Settings); Site console
Memory (Memories, Proposals, Quality, Import/export, search by meaning); the context viewer shows
"Memories in context (n)" for the latest run (owner only). No preview exists.

**Permissions:** personal memories and notes are readable by their owner only, even for Workspace
admins (break-glass excepted); portable memories by a Site admin only under a time-boxed,
second-admin-approved break-glass grant. Run records and the context viewer are owner-only.

## 4. Decisions (Chris, 2026-12-09, asked one at a time)

- **MW-7 (Chris) Viewpoint.** The toggle is _all members_ vs _a member_. At Workspace and Site
  level the member view adds that member's role and project access but **never their personal or
  portable memories or personal notes**; the result says "N personal memories hidden". Members see
  their own full view (personal included) in My memory. No new way to read another member's
  personal memory.
- **MW-8 (Chris) Preview only.** No new recording per run. To look into a past answer, start the
  composer from that message (MW-9); results reflect memories as they are now.
- **MW-9 (Chris) Context.** By default the prompt alone (a fresh thread). Optionally "start from a
  message": pick one of your own past messages; the composer fills in its prompt and uses its
  thread's title, previous two user messages and sticky items as they are now. Shared views
  (Workspace and Site console) may also start from a message, but only from the viewer's own
  (KOBE-957 review; the UI offers it from an answer, which opens My memory).
- **MW-10 (Chris) Detail.** Picked memories in delivery order with bytes used against the budget,
  plus **every** candidate not picked with a plain reason; a Details expander per item shows the
  score breakdown and matched words.
- **MW-11 (Chris) Fix in place.** Per item, the actions the viewer already has elsewhere (edit,
  pin/unpin, archive, tags; members on their own memories, stewards/admins on shared ones), then
  the preview re-runs. Every change goes through the existing rules, versions and audit.
- **MW-12 (Chris) What-if.** Pick the agent (its real Memory setting applies) and optionally
  override the budget (4–16 KiB) for the preview only. Ranking weights are shown, not editable.
- **MW-13 (Chris) Who, Workspace level.** Workspace admins and Workspace memory stewards.
  Site level: Site admins and Site memory stewards. Members: My memory, their own view.
- **MW-14 (Chris) Tools.** A read-only preview tool on the existing admin MCP server, same
  permissions as the UI, shared layers only. Nothing new inside sandboxes (agents keep `recall`).
- **MW-15 (Chris) Site level.** Pick a Workspace and preview its shared layers there, or "Site
  layers only" (Policy + Site memories, what every Workspace gets from the Site). Site layers only
  is keyword-only (no Workspace pays for the prompt's embedding); the UI says "meaning search
  needs a Workspace".
- **MW-16 (Chris) Site read.** The Site Workbench's Workspace picker lists only Workspaces the
  viewer is a member of; for others, "Site layers only". No new cross-Workspace read.

Coordinator defaults (not asked; change on request):

- **MW-D1** The composer also has **Run recall**: what `recall({query})` would return for the
  prompt (same viewpoint rules).
- **MW-D2** Previews call the real embedding model, so they are rate limited per member (e.g. 20
  a minute) and report when vectors were skipped (no model, no pgvector, over the 45 ms budget —
  shown, with an option to wait for the vector leg so a slow model still gives an answer).
- **MW-D3** Notes: the preview lists which `MEMORY.md` files are sent (personal only in the
  member's own view; project notes for the chosen project) and where the 200-line cut falls; topic
  files are listed as available to `recall`, not sent.

## 5. Design

### 5.1 One engine

A server-side `previewRunMemory(viewer, input)` reuses the run path's pure pieces
(`readQueryContext` with a fresh or chosen thread, `laneQuery`, the vector leg, `rankVectors`,
`memoryScore`, `selectRunMemory`, `buildRunMemory` for notes, `rankRecall` for MW-D1) and returns
every candidate with its score parts, verdict and reason, the picked list with bytes, the rendered
block, notes and vector status. It records nothing, starts no sandbox and needs no run.
`readRunCandidates` (today eval-only, needs a run and thread) is refactored so the run path and the
preview share one function; a test pins that a preview and a real run on the same input pick the
same items. The viewpoint (MW-7) is applied before ranking: hidden personal lanes are not read at
all, only counted.

Verdicts: picked · not eligible (no keyword or meaning match) · did not fit the budget · lane
switched off (Workspace/Site switch) · excluded by the agent's Memory setting · archived or
superseded · hidden in this view (counted only) · dropped by the sandbox cap.

### 5.2 Places

- **My memory → Workbench** (any member, own view, Workspace picker for the Workspaces they belong
  to).
- **Workspace console → Memory → Workbench** (MW-13).
- **Site console → Memory → Workbench** (MW-13, MW-15, MW-16).
- Admin MCP: `kaiju_team_memory_preview` / `kaiju_site_memory_preview` (MW-14).
- "Start from a message" (MW-9) is also offered from an answer's menu in the conversation ("Why
  these memories?"), opening My memory → Workbench prefilled.

### 5.3 Screen

Composer on top (prompt, agent, project, optional message, viewpoint, budget override, Workspace
at Site level, Preview and Run recall buttons); results below in three groups: **Picked** (Policy,
pinned, personal, portable, Workspace, Site; bytes bar), **Not picked** (reason chips, filter by
reason and layer), **Notes**. Each row: statement, layer, kind, tags, verdict, Details (score
parts, matched words, similarity vs best), actions (MW-11). The rendered block as the agent gets
it is one click away.

## 6. Non-goals

- No change to the ranking itself; no editable weights (MW-12).
- No per-run selection history (MW-8).
- No new access to other members' personal memory or to Workspaces the viewer is not in (MW-7,
  MW-16).

## 7. Docs

Guide: My memory, Workspace console and Site console memory pages gain a Workbench section;
`docs/guide/memory.md` gains "Why did the agent get (or not get) this memory?"; the admin MCP
reference lists the new tools; whats-new. Nothing for in-sandbox agents (MW-14).

## 8. Build tickets (proposed)

1. **MWB-1 Engine:** `previewRunMemory` + shared refactor of the run path, verdicts, viewpoint,
   parity test, rate limit. (Server; Opus review: it reads across lanes.)
2. **MWB-2 API + admin MCP tools:** routes for the three levels with MW-13/16 permissions, zod
   input, the two MCP tools.
3. **MWB-3 UI:** shared Workbench component, three placements, composer, results, Details, fix in
   place + re-run, "Why these memories?" entry from an answer.
4. **MWB-4 Guide + browser spec:** guide pages, a gate1 spec (a pinned memory is picked; a
   no-match memory shows "not eligible"; a hidden personal count for an admin).
