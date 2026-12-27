# Skill builder: create and iterate on skills from the chat and the artifact column

> **Build status (KOBE-1051 review, 2026-12-26): Implemented.**
>
> - **Built by:** KOBE-961..965 (SKB-1..SKB-5; spec KOBE-925, PR #896), fix KOBE-982; PRs #903..#913, #916, #917.
> - **Diverged from this spec:** none recorded in the ledgers.
> - **Open:** none. The status line below (awaiting approval) is out of date.
>
> This block is the review record; the text below is the spec as agreed and is not rewritten.

Status: decisions answered (2026-12-09), awaiting approval; requested by Chris (KOBE-925, first
of the artifact rail specs). Decisions marked **SB-n (Chris)** are his (SB-7..SB-15 answered one at
a time on 2026-12-09); SB-Dn are coordinator defaults.

## 1. Goal

Make it easy to create, edit and iterate on skills from the main Kaiju screen. A member starts a
skill in the conversation; once a draft exists, a **skill builder** opens in the artifact column
beside the chat; from then on the member can keep going in the chat (the agent edits the skill,
its files, its evals and more) or edit everything directly in the builder, and both stay in step.

## 2. What Chris asked for (2026-12-09)

- **SB-1 (Chris)** A member can start creating a skill in the chat.
- **SB-2 (Chris)** Once the skill is drafted, a skill builder UI shows up in the artifact panel.
- **SB-3 (Chris)** From there the member can continue the chat to edit the skill, the files
  attached to it, its evals and more.
- **SB-4 (Chris)** Or the member can edit everything in the skill builder UI.
- **SB-5 (Chris)** The goal is easier creation, editing and iteration of skills from the main
  Kaiju UI.
- **SB-6 (Chris)** Research how others do it and add suggestions (section 4).

## 3. Today (what the design builds on)

**Skill model.** Drafts (`skill_drafts`, `skill_draft_files`; rev for compare-and-set via
`If-Match`, `started_from`, `from_thread_id`, `synced_rev`, `co_edited`), immutable versions
(`team_skills`/`personal_skills` + versions), eval runs (`skill_eval_runs`), team reviews,
promotion requests, the Site Registry/Catalog. Package format `docs/skill-package.md`: `SKILL.md`,
`scripts/`, `references/`, `assets/`, `evals/cases.yaml` + `evals/fixtures/`, `kaiju.skill.yaml`.
Limits: draft 5 MiB / 200 files; description 1,024 chars; `cases.yaml` 25 cases.

**Workbench.** `/me/skills/drafts/<id>`, opened as a ~90% modal over the workspace (KOBE-452;
KOBE-424 kept builders out of the side column on purpose). Tabs Define (file tree + resizable
editor, SKILL.md frontmatter form, lint, size meter, scan preview, Save version), Test (a chat on a
`skill_test` thread with only the draft loaded) and Eval (cost estimate, per-case ephemeral
sandboxes, optional no-skill baseline, judge model, scorecard; case suggestions built in the
browser). Autosave 400 ms with `If-Match`; a 409 stops autosave until a manual reload.

**Starting from a conversation.** "Make a skill from this" (`/skill`) opens a new Kaiju-agent
thread with the source conversation attached and a skill-creator prompt; the skill-creator catalog
skill (v1.3.0) writes `/workspace/skills/<name>/` and calls `save_skill_draft`, which replaces the
draft's whole file set from the workspace; the chat shows a "Skill draft saved" card with "Open in
Workbench". `/saveskill` does the same from the workspace.

**Gaps that block SB-3/SB-4:**

- Sync is one way: workspace → draft. Builder edits never reach the agent's folder and no tool
  reads a draft.
- Any manual edit (or sharing) cuts the agent off: its next save makes a **new** draft
  (`rev != synced_rev`), so chat and hand edits diverge.
- No agent tools for evals, test runs or manifest generation.
- No live update in an open draft editor (the file editor has one, KOBE-496; drafts do not).
- No artifact-column tab kind for drafts (tab kinds: artifact, `file:`, `app:`).

## 4. How others do it, and what we take

| Product                                  | Pattern                                                                                                                                                                                      | Take for Kaiju                                                                       |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Claude skill-creator                     | Interview → draft → 2–3 test prompts in `evals.json`; runs with skill vs baseline; grader + human feedback per iteration; separate description optimiser on should/shouldn't-trigger queries | Interview-first drafting; skill vs baseline; a **trigger test** for the description  |
| Claude.ai skills                         | Highlight text in skill files → "Edit with Claude", multi-file edits in one pass                                                                                                             | **Select and ask** from the builder                                                  |
| OpenAI GPT builder                       | Create (chat) + Configure (form) + Preview, autosave, explicit Update to publish, version restore                                                                                            | Chat + form on one artifact; draft vs publish kept apart                             |
| ChatGPT Canvas / LangSmith Prompt Canvas | Direct edits + highlight-to-edit; version back button; LangSmith commits with Diff and "use this version"                                                                                    | **Every agent change is a revision with a diff and undo**                            |
| Copilot Studio                           | Describe/Configure; test pane traces a reply to the instruction behind it; test sets up to 100 cases, AI-generated or from test chat, grader grid                                            | Test pane in the builder; **turn a test-chat exchange into an eval case**; case grid |
| Lovable                                  | Direct edits are queued while the AI is working so they do not collide                                                                                                                       | **Queue edits** instead of racing the agent                                          |
| PromptLayer / LangSmith                  | Release labels, approval before production                                                                                                                                                   | Existing team review / promotion stays the gate                                      |

Complaints to design against: the GPT builder chat **overwrites manual edits** (each turn resends
the whole instructions); no red/green diff of AI edits (UiPath, Canvas); lost unsaved updates;
preview that is not what ships; tests skipped entirely (claude.ai skips baselines).

Sources: support.claude.com/en/articles/12512198, github.com/anthropics/skills (skill-creator),
help.openai.com/en/articles/8554397, openai.com/index/introducing-canvas,
learn.microsoft.com (Copilot Studio authoring, test pane, agent evaluation),
docs.langchain.com/langsmith (prompt engineering, write prompt with AI),
docs.promptlayer.com (prompt registry), docs.lovable.dev/features/visual-edit,
community.openai.com threads on builder overwrites (anecdotal).

## 5. Decisions (Chris, 2026-12-09, asked one at a time)

- **SB-7 (Chris) Scope.** This spec is the skill builder only. The Agent builder panel gets its own
  spec next, reusing the tab kind, revisions/diff and live sync built here.
- **SB-8 (Chris) One source of truth.** The draft in Kaiju's database is the only copy. The agent
  gets draft tools (read, patch file by file with a revision check, test, evals). The sandbox
  folder becomes an optional working copy for running scripts. No more second drafts.
- **SB-9 (Chris) Agent edits.** Each agent turn's changes apply to the draft at once as a revision;
  the builder shows a red/green diff with Undo. Nothing ships until the member saves a version.
- **SB-10 (Chris) Concurrent edits.** Builder edits made during an agent turn are saved but held
  until the turn ends, then applied on top; the agent is told what changed on its next turn.
- **SB-11 (Chris) Where building happens.** `/skill` ("Make a skill from this") runs the interview
  in the **current** thread; the builder opens beside it once the first draft exists.
- **SB-12 (Chris) Builder contents.** Everything in the column (Overview, Files, Test, Evals,
  History, Save version / share / promote); the full-page Workbench stays as the wide view of the
  same draft, with a button to switch.
- **SB-13 (Chris) Extras in this build.** Trigger test; test-chat exchange → eval case; improve
  from failures (agent proposes edits for failing cases, as a revision with diff/Undo); select and
  ask ("Ask Kaiju to change this").
- **SB-14 (Chris) Eval cost.** When the agent wants to run evals it shows the cost estimate and the
  member clicks Run (in chat or builder). Single prompts in the Test tab run without asking.
- **SB-15 (Chris) Who.** Today's rules: own drafts; shared drafts co-edited by those they are
  shared with; team versions still go through review/promotion. No new rights.

Coordinator defaults (change on request):

- **SB-D1 Split conversations.** A builder tab belongs to the thread it was opened from and
  follows the KOBE-947 rule (shown while that conversation is on screen).
- **SB-D2 Tools availability.** The draft tools work for drafts the member may edit, in that
  member's own runs; any agent can use them when the member asks (skill-creator uses them by
  default). Policy and deny rules apply as for other tools; no approval prompt for draft edits
  (drafts are private until saved), but eval runs need the SB-14 confirmation.
- **SB-D3 Editing an existing skill.** "Edit beside chat" on a published skill creates a draft from
  its latest version and opens the builder in the current thread.
- **SB-D4 Revisions.** Revisions are kept for the draft's life (bounded: last 100, older ones
  squashed), each with author (member or agent + run), time and a one-line summary.

## 6. Design

### 6.1 One draft, two editors

The **draft is the single source of truth** (database, `rev`). The chat agent edits it through new
draft tools instead of pushing a workspace folder:

- `read_skill_draft(id)` → files + rev.
- `edit_skill_draft(id, rev, changes[])` → file-level patches (create, replace, patch, delete),
  compare-and-set on rev; a stale rev returns the current files so the agent re-applies.
- `run_skill_draft_eval(id, …)` / `test_skill_draft(id, prompt)` / `suggest_cases(id)` (subject to
  the same cost estimate and policy as the Eval tab).

The builder writes through the existing draft routes. Both sides bump `rev`; the builder updates
live when the agent changes the draft (a `skill_draft.changed` event like KOBE-496's file
changes). `/workspace/skills/<name>/` becomes an optional mirror the agent can materialise to run
scripts, not the source. The "manual edit makes a new draft" rule goes away.

### 6.2 Agent changes are revisions

Each agent turn that edits the draft creates a **revision** (author agent, turn link, summary). The
builder shows it with a red/green diff and **Undo** (restores the previous revision). Builder edits
made while the agent is running are queued and applied after its turn, then the agent is told
what changed (Lovable pattern), so neither side overwrites the other.

### 6.3 The builder tab

A new artifact-column tab kind `skill:<draftId>` that renders a column-width builder:

- **Overview**: name, description (with lint and the trigger test), when-to-use, status.
- **Files**: tree + editor (SKILL.md form, references, scripts, assets), select text → "Ask Kaiju
  to change this" (sends the selection and instruction to the chat).
- **Test**: a small test chat with only the draft loaded; any exchange can be saved as an eval
  case.
- **Evals**: case grid (input, expected, grader), Run (with cost estimate), skill vs baseline
  results, history; cases can come from suggestions, from test chat, or from the agent.
- **History**: revisions (agent and member), diffs, restore; **Save version** and the existing
  share / team review / promotion actions.

It opens automatically when the agent first saves a draft in this thread, from the "Skill draft
saved" card, from `/skill`, and from Skills pages ("Open beside chat"). The full Workbench stays
for wide editing and links back.

### 6.4 Starting in the chat

`/skill` (or "Make a skill from this conversation") keeps the skill-creator interview but now in
the **current** thread (no new thread), and the draft is created at the first useful point (name +
description + body), so the builder appears early.

### 6.5 Suggestions beyond the brief

1. **Trigger test**: generate should-trigger and near-miss prompts for the description and show
   which would fire the skill (the description decides when a skill is used).
2. **Skill vs baseline side by side** on each eval case (exists in `full` runs; surface it).
3. **Turn a test exchange into a case** (Copilot Studio pattern).
4. **"Why did it do that?"** in the test pane: link a reply's steps to the SKILL.md section or file
   the agent read.
5. **Improve from failures**: after an eval, the agent proposes edits targeted at failing cases
   (as a revision with diff).
6. **Portable export** stays `SKILL.md` + folder (others are converging on it).

## 7. Non-goals

- No bypass of team review, promotion, scanning or policy; publishing stays where it is.
- The Agent builder panel (SB-7, next spec).

## 8. Docs

Guide: `agents/skills.md` (builder beside the chat), `getting-started/layout.md` (new tab kind),
`for-agents/working-in-a-sandbox.md` (draft tools replace the folder push), whats-new.

## 9. Build tickets (proposed, in order)

1. **SKB-1 Draft revisions + live changes** (server, migration first): revision rows with author
   and summary, Undo/restore, a `skill_draft.changed` event and the queued-edit rule (SB-10);
   remove the "manual edit makes a new draft" path. Opus security + DB review.
2. **SKB-2 Agent draft tools** (server + sandbox-agent): `read_skill_draft`, `edit_skill_draft`
   (file patches, rev check), `test_skill_draft`, `run_skill_draft_eval` (estimate + member
   confirmation, SB-14), `suggest_cases`; skill-creator v1.4 uses them and runs in the current
   thread (SB-11). Opus security review.
3. **SKB-3 Builder tab** (web): `skill:<draftId>` tab kind; Overview, Files, Test, Evals,
   History; diff/Undo; live updates; open/switch to the full Workbench; entry points (card,
   `/skill`, Skills pages, "Edit beside chat").
4. **SKB-4 Extras** (SB-13): trigger test, test exchange → case, improve from failures, select and
   ask.
5. **SKB-5 Guide + browser spec**: guide pages and a gate1 spec (create a skill in chat → builder
   opens → agent edit shows a diff → Undo → manual edit queued during a turn → eval estimate and
   Run).
