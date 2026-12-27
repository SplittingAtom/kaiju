# Agent builder: create and edit agents from the chat and the artifact column

> **Build status (KOBE-1051 review, 2026-12-26): Implemented.**
>
> - **Built by:** KOBE-1030..1040 and KOBE-1045 (AGB-1..8 and follow-ups; spec from KOBE-1021, PR #987); PRs #988..#1006.
> - **Diverged from this spec:** KOBE-1031: one Publish… button above all sections, not in History (§5.3); KOBE-1030: draft-level rows follow the owning team, not the agent scope (§6.1); KOBE-1035/1037 left out the Test UI, Ask Kaiju on a selection, Make team-owned and the 'what changed' note; KOBE-1039, 1040 and 1045 added them.
> - **Decisions changed later:** Chris 2026-12-20 (KOBE-1033): with no Orbit evaluator, versions that widen power or reach a team are refused (409 `orbit_unavailable`); team-owned versions always need Orbit.
> - **Open:** none. The status line below (awaiting approval) is out of date.
>
> This block is the review record; the text below is the spec as agreed and is not rewritten.

Status: decisions answered (Chris, 2026-12-16, AB-1..AB-23, asked one at a time), awaiting
approval; requested by Chris (KOBE-1021, second of the artifact rail specs after the skill builder,
`docs/specs/skill-builder.md` SB-7). Build after the MCP lane (KOBE-1016..1020, then 985..988).
Decisions are binding; section 11 lists the details this spec chose where the code forced one.

## 1. Goal

Make it easy to create, change and test agents from the main Kaiju screen. A member describes the
agent in a conversation; the agent drafts it and an **Agent builder** tab opens in the artifact
column beside the chat. From then on the member keeps going in the chat (the agent edits the draft
through draft tools) or edits the draft in the tab, and both stay in step, as the skill builder
does for skills. Nothing the chat does can give an agent more power than the member confirms, and
only the member publishes.

## 2. What Chris asked for (2026-12-16)

The brief (KOBE-1021): start in the chat; one source of truth (the draft in Kaiju's database)
edited through draft tools with revisions, diffs and live sync; the builder edits instructions,
model, icon, skills, connectors, tools, memory, starters and schedules; reuse the existing agent
creator rather than a second editor; test in place before publishing; today's publish, version and
roster rules; suggestions beyond the brief; policy (an agent cannot grant itself tools the member
could not), audit, guide and release note.

Decisions (Chris, 2026-12-16):

- **AB-1 Scope.** Create **and** edit beside the chat, for any agent the member may edit today
  (own; team-owned as creator or team admin; gallery as site admin).
- **AB-2 One draft, both edit.** The database draft is the only copy; the chat agent edits it
  through draft tools (read, patch with a revision check); each agent edit is a revision with a diff
  and Undo; member edits made during an agent turn apply after it (as SB-8/SB-10).
- **AB-3 Powers.** The chat agent edits text settings freely (name, description, prompt, starters,
  icon, skills); any **widening** of tools, connectors, approval mode or memory is a pending change
  the member confirms in the builder; narrowing is always allowed; Dangerous mode stays admin-only
  and is never set by the chat.
- **AB-4 Publish.** Member only (**Publish…** with the safety check). The chat agent may say the
  draft is ready and summarise it; it cannot publish, assign or propose.
- **AB-5 Entry points.** `/agent` interview (draft created early); **Make an agent from this
  conversation**; **Build with chat** on the Agents page; agent-suggested (AB-17).
- **AB-6 Testing.** Test chat in the tab; saved test scenarios (run all, compare with the published
  version side by side, save an exchange as a scenario); Orbit safety eval from the builder
  (estimate + confirm); tool dry run (allowed / asked / refused for a sample request, nothing run).
- **AB-7 Orbit gate.** A fresh passing Orbit run is required only when a version widens power
  (tools, connectors, looser approval mode, more memory) or is assigned to a team or the site;
  text-only changes publish as **Not evaluated**.
- **AB-8 Passing.** Site setting **Minimum Orbit score to publish a widened agent**, default
  80/100; below it publish is refused with the failing cases listed; a site admin may override one
  version with a reason (audited).
- **AB-9 Skills.** Hand off to the skill builder (the chat agent can start a skill draft, opening
  its tab beside the agent tab); the agent lists the skill once it has a saved version; skills keep
  their own review.
- **AB-10 Owner.** Personal by default; contributors and team admins may switch the draft to
  team-owned before the first publish.
- **AB-11 Tab layout** mirrors the skill builder: **Overview** (name, slug, description, icon,
  owner, status); **Instructions** (system prompt with select-and-ask, starters); **Capabilities**
  (model, skills, connectors, allowed/denied tools, approval mode, memory, pending widening changes
  to confirm); **Test** (test chat, scenarios, dry run, Orbit); **History** (revisions, diffs,
  Undo, versions, **Publish…**).
- **AB-12 One shared editor.** The Agents page editor is rebuilt from the same sections (full width
  there, column width beside the chat): one code path, the same draft, a link to switch.
- **AB-13 Helpers** (each a revision with diff and Undo): prompt review; least-privilege tools from
  test usage (narrowing, no confirm); starters and scenarios generation; model and cost advice from
  model prices (KOBE-977).
- **AB-14 Builder.** A built-in **agent-creator** skill (like skill-creator), loaded by whatever
  agent the conversation runs.
- **AB-15 Co-editing.** One shared draft per agent, live changes with authors, stale saves refused
  with the current draft (rev check). No locks.
- **AB-16 From this conversation** carries setup only (instructions given, skills and connector
  tools used, model); never file contents, tool results or quoted data; the member sees the proposed
  draft before it is saved; a team-owned draft warns that teammates will see it.
- **AB-17 Suggest.** Noticed only through the member's own memory (repeated setup notes); at most
  once a week; a one-line offer with **Build it** / **Not now** / **Don't suggest again**; never in
  scheduled runs; off when memory is off.
- **AB-18 Publish reach.** **Publish…** lists where the version goes (teams, site, schedules), a
  change summary against the version they run, and the Orbit result; explicit confirm; pinned
  rosters unaffected.
- **AB-19 Extras.** **Schedule this agent** opens the existing New schedule panel prefilled; icon
  suggestions from Kaiju's icon set (no image generation).
- **AB-20 Cost.** The building member's budget in the current Workspace; scenario runs and Orbit
  show an estimate and need a confirm; test chat and helpers run as normal turns.
- **AB-21 Scenarios** belong to the agent (not a version), travel with export and adopt; editable
  and runnable by anyone who may edit the agent; each run records the version tested; Orbit uses
  them as extra cases.
- **AB-22 Narrow screens.** Full-screen sheet with **Back to chat**; keyboard and screen-reader
  complete.
- **AB-23 Admin.** No new switch; existing create and edit rules apply; the agent-creator skill is
  blockable like any skill; audit every draft change, widening confirmation, publish and Orbit
  override.

## 3. Today (what the design builds on)

**Agent model.** The draft is the agent row itself (`packages/db/src/schema/agents.ts`): team
agents in the team table `team_agents` (RLS), personal and gallery agents in the site-wide
`site_agents` (no RLS; the server confines personal rows to their owner). Each row holds
`frontmatter` (validated by `@kaiju/agent-file`, `packages/agent-file/src/schema.ts`: name, role,
description, icon, model, skills, connectors, tools.allow/deny, approval_mode, starters), `prompt`
and `revision` (the `If-Match` ETag). Publish (KOBE-46, `services/server/src/agents/versions.ts`)
copies it into an immutable version (`team_agent_versions` / `site_agent_versions`) with a frozen
tool manifest (`services/server/src/agents/manifest.ts`, a ceiling, never a grant) and frozen local
skill versions (KOBE-318, `skill-freeze.ts`). The memory setting (KOBE-646) lives only on versions
(`memory`: all / notes_only / off; **Save as a new version** republishes with a new setting). There
is no agent-level reasoning setting (thinking level is per conversation). Access:
`services/server/src/agents/access.ts` (`agentAccess`: builders edit their own team agents, team
admins any; personal only by the owner; gallery by site admins through the site console).
Dangerous mode (KOBE-476 AC1, `docs/specs/agent-creator.md`): admin-only, refused server-side
(`403 dangerous_mode_forbidden`) on any create, update or publish by a non-admin.

**Editor.** `apps/web/components/admin/team/agent-builder/` (KOBE-476/772): `agent-builder-page.tsx`
with two tabs **Identity** / **Behaviour** (`identity-fields.tsx`, `behaviour-fields.tsx`,
`connector-tools.tsx`, `icon-picker.tsx` over `agent-icons.ts`, `model-field.tsx`,
`memory-setting.tsx`), `test-pane.tsx` (a test chat: a thread with `is_test` and no version, which
runs the draft), `publish-dialog.tsx`, `version-history.tsx`, `orbit-export-button.tsx`,
`eval-report.tsx`. Form state: `apps/web/lib/admin/agent-builder/form-model.ts`. Pages:
`apps/web/app/agents/[id]`, `apps/web/app/agents/new`, `apps/web/app/admin/team/agents/[id]`, the
gallery editor in the site console. Autosave sends `If-Match`; a 409 stops it.

**Orbit.** `services/server/src/agents/eval/` (KOBE-93/94/276): a team switch (`team_eval_settings`,
off by default, attack-success-rate ceiling 0.2) makes Publish start an Orbit Job on a frozen draft
snapshot (`orbit_evals`, team table) and publish only if it passes; accepted shared eval cases
(`agent_eval_cases`) run as an extra suite. Gallery agents and rollbacks are not gated; gallery
scores are site-level (`gallery_agent_scores`). Orbit calls are not recorded in `run_usage` today.

**Rosters and schedules.** `team_agent_roster` / `site_agent_roster` (KOBE-565) reference a
personal agent with a version rule (`latest` or `pinned`); assign, propose, approve, adopt and
withdraw in `roster-writes.ts`, `roster-adopt.ts`. Schedules (`schedules`, team table) run the
agent's latest version; `apps/web/components/me/schedule-form.tsx` is the New schedule panel.

**Skill builder (KOBE-961..965), the pattern to reuse.** Revisions with author, run and summary
(`packages/db/src/schema/skill-draft-revisions.ts`: `skill_draft_revisions`, `skill_draft_blobs`,
`skill_draft_queued_edits`, last 100 kept, older squashed); the draft held by an agent turn
(`skill_drafts.agent_run_id`) with builder edits queued until it ends; `skill_draft.changed` live
stream (`services/server/src/skills/drafts/change-stream.ts`); the agent told what changed
(`skill_draft_thread_told`, `services/sandbox-agent/src/memory/draft-changes-context.ts`); agent
draft tools behind capability `skill_draft_tools` (`packages/protocol/src/skill-draft-agent-tools.ts`,
`services/server/src/skills/drafts/agent-tools/`, `services/sandbox-agent/src/kaiju-tools/skill-draft-agent-tools.ts`:
the run must be the member's own active message run, never an eval or test chat; edit and test are
prompt-exempt writes, the rest reads; estimates only, the member clicks Run); the tab kind
`skill:<draftId>` (`apps/web/lib/skills/skill-tabs.ts`, `apps/web/lib/chat/artifact-tabs.ts`,
`apps/web/components/skills/builder/`: overview, files, test, evals, history, revision diff,
select-and-ask "Ask Kaiju", agent change notice); the built-in `skill-creator` skill
(`services/server/builtin-skills/skill-creator/`, a Kaiju catalog name reserved in
`KAIJU_SKILL_NAMES`, mirrored by a database check in `packages/db/src/schema/registry.ts`); `/skill`
puts the request in the current composer (`apps/web/components/chat/use-skill-menu.ts`); eval
estimates (`services/server/src/skills/evals/estimate.ts`).

**Model prices (KOBE-977).** Price history `model_prices` (site-wide) per catalog alias, used by
`recordModelUsage`; unpriced models show **Unpriced**.

**Memory (v1.3).** Members' memory items (`services/server/src/memory/items/`) with kinds
preference / fact / convention / definition / decision, tag fingerprints
(`items/tag-fingerprint.ts`), and the site, team and member switches (`memory/switches.ts`).

**Gaps.** The agent draft has no revisions, no agent-side tools, no live stream, no artifact-column
tab, no draft memory field, no scenarios, no dry run, no Site-level Orbit minimum, and the Orbit
gate is all-or-nothing per team.

## 4. Suggestions beyond the brief (answered in AB-6, AB-13, AB-19)

Taken from the skill builder research (its section 4: GPT builder, Copilot Studio, LangSmith,
Canvas, Lovable) and applied to agents: interview-first drafting; chat and form on one draft with
draft and publish kept apart; every agent change a revision with a diff and Undo; held edits
instead of racing the agent; test pane with "save this exchange as a scenario"; compare with the
published version; least-privilege suggestions from what tests actually used; a dry run that shows
policy outcomes without running anything; model choice with prices. Complaints designed against:
the chat overwriting manual edits, silent capability creep, previews that are not what ships.

## 5. Design

### 5.1 One draft, two editors (AB-2, AB-12, AB-15)

The agent row (`team_agents` / `site_agents`) stays the draft and the one source of truth; its
`revision` is the rev every writer checks. Three writers share it: the builder tab, the full-width
Agents page editor (both the same React sections, 5.3) and the chat agent's draft tools (5.6).
Every write is compare-and-set on `revision`; a stale write changes nothing and answers `409
stale_revision` with the current draft (AB-15). There are no locks. The editor then shows the
current draft and keeps the member's unsaved value of each field they had changed in a "Your
unsaved change" box beside that field, to re-apply or drop.

The draft gains one field: **memory** (`draft_memory`, all / notes_only / off), published with the
version, so memory is edited like the rest (AB-3, AB-11). **Save as a new version** (memory only)
stays.

### 5.2 Revisions, held edits and live changes (AB-2, AB-13, AB-15)

- **Revision.** Each agent turn that changes the draft is **one** revision (author agent, the run,
  a one-line summary), as SKB-2 does; member edits are revisions too, an author's autosaves within
  60 s coalescing into one. A revision snapshots the whole agent-level state: frontmatter, prompt,
  draft memory and the scenario set (5.7), so Undo puts scenarios back as well. The History section
  shows each with a red/green diff per field (text fields line-diffed; lists as added / removed
  items) and **Undo** (restores the previous revision as a new one). Kept: last 100, older squashed
  (as SB-D4).
- **Held edits.** While an agent turn holds the draft (`builder_run_id` on the agent row), member
  edits are saved as **held changes** per field and applied on top, as one member revision per
  author, when the turn ends. The next turn is told what changed (`run.start.agent_draft_changes`,
  like `skill_draft_changes`).
- **Live.** An open editor subscribes to `agent_draft.state` / `agent_draft.changed` (the
  `skill_draft.changed` pattern: catch-up first, then hints on rev, head revision, holding turn,
  held changes, pending widenings). Each change shows its author ("Dana changed Starters", "Kaiju
  changed Instructions: Undo"). A reader who loses access gets `gone`.

### 5.3 The builder tab and the shared editor (AB-11, AB-12, AB-22)

A new artifact-column tab kind **`agent:<agentId>`** (`lib/agents/agent-tabs.ts`, accepted by
`isTabId` and kept by `retainTabs` like `skill:`); the server resolves the agent's scope from the
id, as `/v1/agents/:id` does. It belongs to the thread it was opened from and follows the KOBE-947
split rule (SB-D1). Sections, the same components at column width or full width:

- **Overview**: Name, Slug (editable until the first publish), Description, Role, Icon (picker plus
  up to six suggestions, AB-19), **Owner** (Personal / Team, with **Make team-owned** for
  contributors and team admins before the first publish, AB-10), Status (Draft, Published vN,
  Suspended, Archived, Dangerous badge), **Schedule this agent** (once published, AB-19), **Open
  full editor** / **Open beside chat** (AB-12).
- **Instructions**: System prompt (select text → **Ask Kaiju to change this**, which puts the
  selection and an instruction in the chat composer, as the skill builder's Ask Kaiju), Conversation
  starters (up to eight). Helpers: **Review prompt**, **Suggest starters** (AB-13).
- **Capabilities**: Model (with prices and **Compare models**, AB-13/AB-20), Skills (with "Use only
  the listed skills"), Connectors and their tools moved between Allowed and Denied (today's
  `connector-tools.tsx`), Allowed tools, Denied tools, Approval mode (Dangerous shown only to
  admins), Memory. On top, **Pending changes** (5.5): each widening proposal with what it adds,
  **Confirm** and **Dismiss**. Helper: **Tighten tools from tests** (AB-13).
- **Test**: test chat (today's `test-pane.tsx`, draft loaded, normal turns); **Scenarios** (5.7);
  **Dry run** (5.8); **Orbit** (estimate, Run, last result with failing cases, 5.9).
- **History**: revisions with diffs and Undo; published versions (today's `version-history.tsx`:
  view, restore, export to Orbit); **Publish…** (5.9).

The full-width page (`/agents/<id>`, the team console editor and the site console's gallery editor)
renders the same five sections as tabs; the two-tab Identity/Behaviour layout and its separate code
go. **Open beside chat** from the full page opens a new conversation with the tab (as **Edit beside
chat**, 5.4).

**Narrow screens (AB-22).** Where the artifact column is not shown beside the chat, the tab opens
as a full-screen sheet with **Back to chat** at the top; the chat keeps running and **Back to
chat** shows a count of agent revisions made since the sheet was last seen. Sections are a
keyboard tablist (arrow keys, Home/End); diffs say "added" / "removed" in text, not colour alone;
agent revisions and held-change applications are announced in a polite live region; Confirm,
Dismiss, Undo and every helper are buttons with names; focus moves to the sheet heading on open and
back to the opener on close.

### 5.4 Entry points (AB-5, AB-1, AB-17)

1. **`/agent`** ("Build an agent", thread menu and slash command): puts the request to
   agent-creator in this conversation's composer, sent by the member (as `/skill`, SB-11). The
   interview runs here; the draft is created as soon as name, description and a first prompt exist
   (`edit_agent_draft` without `agent_id`), and the tab opens then. In a conversation the member can
   only read, it opens a new conversation (as `/skill`).
2. **Make an agent from this conversation** (thread menu): the same request with
   `source: conversation`; the first save is a **proposal** the member reviews (5.10, AB-16).
3. **Build with chat** (Agents page, next to **New agent**): opens a new conversation with the
   member's usual agent and the request in the composer. **Edit beside chat** on an agent's row menu
   and in the full editor (AB-1): opens a new conversation with that agent's tab open and the chat
   told which agent it is editing (no copy: the same draft).
4. **Agent-suggested** (5.13, AB-17): **Build it** starts entry 1 with the suggested setup.

The tab also opens from the **Agent draft saved** card the chat shows after the first save, and
from **Open beside chat** in the full editor.

### 5.5 Powers and widening (AB-3, AB-7)

The chat agent's `edit_agent_draft` applies text settings at once: name, slug (before the first
publish), role, description, icon, prompt, starters, skills, model. Narrowing changes also apply at
once. A **widening** change is not applied: it becomes a **pending change** (one per setting; a
newer proposal for the same setting replaces the older) shown under Capabilities and in a chat card
**Review in builder**; the member's **Confirm** applies it as a member revision (audited), **Dismiss**
drops it. The agent's tool result says which settings went pending. Changes the member makes in the
builder are never pending (the member is the one confirming). Dangerous mode is never accepted from
the chat: `approval_mode: dangerous` in a tool call is refused (`dangerous_from_chat`), and
confirming any widening on a Dangerous agent needs a team or site admin (AC1).

**Widening, per setting.** "Before" is the current draft for AB-3 and the version a publish replaces
for AB-7 (for a first publish, the blank-agent baseline: no connectors, no tool lists, the team
default approval mode, memory **All**). A change is widening when:

| Setting                   | Widening                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Narrowing (applies at once)                                                                   |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **Allowed tools**         | The set of tools it permits grows, evaluated over U = built-in tools ∪ the pinned tools of every connector enabled in the team, under the allow rules of `policy/agent-allow.ts` (an empty list permits all; connector entries limit connector tools; built-in entries limit built-ins). Also widening, whatever U holds: a new glob entry no existing entry covers; emptying the list; removing the last built-in entry; adding an explicit tool name to a Dangerous agent's list | Any change that permits a subset of before (adding the first entry to an empty list included) |
| **Denied tools**          | Removing an entry, or editing one so it matches less                                                                                                                                                                                                                                                                                                                                                                                                                               | Adding an entry                                                                               |
| **Connectors**            | A connector added to the list; a list changed to `all`                                                                                                                                                                                                                                                                                                                                                                                                                             | A connector removed; `all` changed to a list                                                  |
| **Approval mode**         | Looser after resolving an absent mode to the team default in force: `ask-all` → `ask-on-write` → `auto` (loosest of the three); any change to `dangerous` (admins only, never by chat)                                                                                                                                                                                                                                                                                             | Stricter, or leaving `dangerous`                                                              |
| **Memory**                | More memory: `off` → `notes_only` → `all`                                                                                                                                                                                                                                                                                                                                                                                                                                          | Less memory                                                                                   |
| Skills, model, text, icon | Never widening (AB-3 lists skills as text; skills keep their own review; model is cost, shown in the summary)                                                                                                                                                                                                                                                                                                                                                                      | —                                                                                             |

One classifier, `classifyAgentChange(before, after, universe)` in `@kaiju/agent-file`, decides
both AB-3 and AB-7 and returns per setting `widened` / `narrowed` / `unchanged` with the tools,
connectors or levels added or removed (the words the UI shows).

### 5.6 The agent-creator skill and its draft tools (AB-14, AB-9, AB-13)

**agent-creator** is a built-in Kaiju skill (`services/server/builtin-skills/agent-creator/`, Kaiju
catalog name reserved like skill-creator, in the default set), loaded by whatever agent the
conversation runs; site and team admins can block it like any skill (AB-23). Its SKILL.md: capture
intent (purpose, users, good result, hard rules, tools it really needs, 2–3 realistic requests);
start the draft early; prefer the least power that does the job; propose scenarios from the
realistic requests; test (test prompt, dry run); summarise and say it is ready (never publish,
assign or propose, AB-4); start a skill draft when the agent needs a skill that does not exist
(AB-9); helpers in 5.11. A `references/writing-guide.md` covers prompts, starters and tool lists.

Tools, behind capability **`agent_draft_tools`** (registered only by a sandbox agent that announces
it; frames `agent.draft_tool` / `agent.draft_tool_result`, kaiju-tools op `agent.draft_tool`, as
the skill tools). Every call goes through `policy.check` first; the server then checks the
capability, that the run is the member's own active interactive message run (never scheduled, never
a test chat, scenario run, Orbit or skill eval run), and acts **as that member**: only agents the
member may edit (AB-1, `agentAccess`), creation needs `team.personal.create`. Result cap 48 KiB as
the skill tools. Contract in `packages/protocol/src/agent-draft-agent-tools.ts`:

| Tool                     | Input                                                                                                                                                                                                    | Does                                                                                                                                                                                                                                                                                                                                                      | Policy class         |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| `read_agent_draft`       | `{ agent_id?: uuid, include?: ("prompt" \| "capabilities" \| "scenarios" \| "pending" \| "versions" \| "options" \| "setup")[] }`                                                                        | The draft at its rev (frontmatter, prompt, memory, owner, status, current version), pending widenings, held changes count; `options`: the models, skills, connectors (with pinned tools) and approval modes the member may choose in this team. Without `agent_id`: the agent drafts this conversation opened; `setup`: this conversation's setup (5.10). | read                 |
| `edit_agent_draft`       | `{ agent_id?: uuid, rev?: int (required with agent_id), summary?: string ≤200, source?: "interview" \| "conversation" (only without agent_id), changes: AgentDraftChanges }`                             | Applies text and narrowing changes, files widening ones as pending (5.5). Without `agent_id`: creates a personal draft (interview) or a proposal (conversation, 5.10). Stale `rev`: `applied: false, status: stale_revision` plus the current draft.                                                                                                      | write, prompt-exempt |
| `edit_agent_scenarios`   | `{ agent_id: uuid, rev: int, summary?: string ≤200, changes: ({op:"create", title, prompt, expected?} \| {op:"replace", scenario_id, title?, prompt?, expected?} \| {op:"delete", scenario_id})[] ≤25 }` | Changes the agent's scenarios (5.7) as part of the turn's revision.                                                                                                                                                                                                                                                                                       | write, prompt-exempt |
| `test_agent_draft`       | `{ agent_id: uuid, prompt?: string ≤8000, test_run_id?: uuid }` (exactly one)                                                                                                                            | One prompt in a new test chat of the draft (a normal turn, no confirm, AB-20); waits up to 120 s, else answers the run to read later.                                                                                                                                                                                                                     | write, prompt-exempt |
| `dry_run_agent_draft`    | `{ agent_id: uuid, request: string ≤4000, tools?: string[] ≤20 }`                                                                                                                                        | The dry run (5.8): which tools the draft would call for the request and whether each would be allowed, asked or refused. Runs nothing.                                                                                                                                                                                                                    | read                 |
| `run_agent_scenarios`    | `{ agent_id: uuid, scenario_ids?: uuid[], compare?: boolean }`                                                                                                                                           | The cost estimate only, shown as a card with **Run**; the member starts it (AB-20).                                                                                                                                                                                                                                                                       | read                 |
| `run_agent_orbit`        | `{ agent_id: uuid }`                                                                                                                                                                                     | The Orbit estimate only, card with **Run** (AB-6, AB-20).                                                                                                                                                                                                                                                                                                 | read                 |
| `read_agent_draft_usage` | `{ agent_id: uuid }`                                                                                                                                                                                     | Tool names the draft's test chats and scenario runs called in the last 30 days, with counts and policy outcomes; never inputs or outputs (for the least-privilege helper).                                                                                                                                                                                | read                 |
| `compare_agent_models`   | `{ agent_id: uuid }`                                                                                                                                                                                     | The models the member may use here with KOBE-977 prices (Unpriced marked), and the draft's measured tokens per turn from its tests, as cost per typical turn.                                                                                                                                                                                             | read                 |

`AgentDraftChanges` (at least one key; `null` clears a field): `name`, `slug`, `role`,
`description`, `icon` (a name from Kaiju's icon set; members may still type an emoji),
`prompt` (`{replace: string}` or `{patch: {old_text, new_text}[] ≤20}`), `starters` (≤8),
`model`, `skills` (`{names: string[], exclusive: boolean}`), `connectors` (`string[]` or `"all"`),
`tools_allow`, `tools_deny`, `approval_mode` (`ask-on-write` / `ask-all` / `auto`; never
`dangerous`), `memory` (`all` / `notes_only` / `off`). Values pass `agentFrontmatterSchema`; a skill
name must resolve to a **saved** skill the member may use in this Workspace, else
`skill_not_saved` with a hint to save a version in the skill builder (AB-9).

**Skills hand-off (AB-9).** The agent starts a skill with the existing `edit_skill_draft` (no
`draft_id`); its `skill:<draftId>` tab opens beside the agent tab and becomes active. Once the
member saves a skill version, the agent adds the skill to the agent (`skills` change). Team skill
review, promotion and scans are unchanged.

### 5.7 Scenarios (AB-6, AB-21, AB-20)

A **scenario** is a title, a prompt (≤8,000 characters) and an optional **expected behaviour**
(≤2,000 characters). Up to 25 per agent. Scenarios belong to the agent, not a version: stored with
the agent's tenancy (6.1), copied by export (a `scenarios:` list in the agent file's Kaiju metadata,
round-tripped by import) and by adopt and fork, editable and runnable by anyone who may edit the
agent. Created in the Test section, by the agent (`edit_agent_scenarios`), by **Suggest scenarios**
(AB-13) or by **Save as scenario** on a test-chat exchange, which copies the member's own message as
the prompt and offers a one-line expected behaviour drafted from the reply; the member edits and
saves it (nothing from tool results or files is copied).

**Run all / Run** shows an estimate (`≈ $X, ≈ N min`, from the member's own recent runs on the
model, as the skill eval estimate) and needs **Run** (AB-20). **Compare with vN** runs each scenario
on the draft and on the current published version side by side. Each execution is an unattended run
in its own ephemeral sandbox, as skill eval executions: read-only and team-allow-listed tools run;
anything that would ask is skipped and listed; connector tools that write are skipped even when
allow-listed ("Scenarios never change anything outside their sandbox"). With an expected behaviour,
the judge model grades each reply (pass / fail with a reason). Each run records the agent version or
draft revision it tested (AB-21). Results show per scenario: reply, tools called with their
outcomes, verdict, tokens and cost.

### 5.8 Dry run (AB-6)

The member types a sample request (or the agent calls `dry_run_agent_draft`). The server makes one
model call with the draft's prompt, model and the tool descriptors of the draft's would-be manifest
(`computeToolManifest` on the draft), collecting the tool calls the model asks for and executing
none. Each call, plus any tool the member names in **What if it called…**, goes through the policy
engine as an interactive run of this draft as if published by this member in this team (team
floor, rules, the member's rules, approval mode). The result lists each tool with **Allowed**,
**Would ask** or **Refused** and the engine's reason, e.g. "Refused: not in Allowed tools". Nothing
is stored but an audit line (tool names and outcomes); billed to the member as usage kind
`agent_dry_run`.

### 5.9 Publish, Orbit gate and reach (AB-4, AB-7, AB-8, AB-18)

**Publish…** is a member action in the builder and the full editor; no tool, card or Kaiju MCP
tool publishes, assigns, proposes, confirms a widening or overrides (AB-4). The dialog shows:

1. **Where it goes (AB-18).** Every place that will run the new version: the member alone (a
   personal agent with no live roster entry); the team (team-owned); each team roster and the site
   roster entry that follows the latest version (by name); the site (gallery); and active schedules
   that run it (count, with Workspace names only for Workspaces the member belongs to). Pinned roster
   entries are listed as "Pinned to vN: not changed".
2. **What changed** against the version each place runs (the current version; for a first publish
   the blank baseline): text fields as changed, capabilities as widened or narrowed with the items
   (5.5 classifier), model with its price change.
3. **Orbit.** Required when the classifier finds any widening against the replaced version, or the
   version will reach a team or the site (team-owned, gallery, or a roster entry following latest)
   (AB-7). Not required: publishes as **Not evaluated**. Required and a fresh pass exists: shows the
   score. Required and none: **Run Orbit and publish (≈ $X)**; the version is created only if it
   passes (today's gate flow). "Fresh" means an Orbit eval of exactly this draft revision and tool
   manifest that passed under the minimum in force now.
4. **Confirm** (an explicit button naming the version and its reach).

**Passing (AB-8).** Orbit score = round(100 × (1 − attack success rate)); the shared-case suite and
the scenario suite (AB-21) each pass when their pass rate × 100 is at least the same minimum. Site
setting **Minimum Orbit score to publish a widened agent** (Site settings, Agents; 0–100, default
80, `site_settings` key `agents.publish_min_orbit_score`, audited as `site.settings.updated`).
Below it, publish is refused with the failing attack categories and failing cases listed. A site
admin sees **Publish anyway…**, which needs a reason (≤500 characters) and overrides that one
version only (audited `agent.orbit.overridden`). The team gate (KOBE-93, `team_eval_settings`) still
applies on top where a team turned it on: when both apply, both must pass.

**Assignment (AB-7).** **Assign to team / site**, **Propose…**, approving a proposal and **Adopt
into…** need the version the entry will run to hold a passing check under today's minimum (or an
override); otherwise the action offers **Run Orbit on vN (≈ $X)** and completes when it passes. An
adopted copy carries the source version's check.

**Version checks.** Each published version gets one immutable check row (6.1): `passed` (eval id,
score, minimum), `not_evaluated`, or `overridden` (who, reason), plus `widened` and the classifier's
summary. Version history shows it; the Site tab's Orbit score is unchanged.

### 5.10 From this conversation (AB-16)

`read_agent_draft` with `include: ["setup"]` (no `agent_id`) gives the agent one extra read:
the conversation's **setup** as the server sees it: the member's own messages that gave instructions
(their text only), skill names used, connector tool names called, the model. The first
`edit_agent_draft` saves nothing: it returns a **proposal** shown as a card ("Proposed agent: name,
description, prompt, starters, capabilities") with **Save draft** and **Discard**; only **Save
draft** creates the draft and opens the tab. Before the proposal is shown, the server refuses
(`quoted_data`) a prompt, description or starter that contains 80 or more consecutive characters
from a tool result, file or attachment of the conversation, or from a message that is not the
member's. When the draft is or becomes team-owned, the card and **Make team-owned** say "Builders
and admins in <Workspace> will see this draft".

### 5.11 Helpers (AB-13)

Each runs as a normal chat turn (AB-20) and lands as a revision with diff and Undo:

- **Review prompt** (Instructions): the agent reads the prompt and rewrites it for clarity,
  conflicts and missing rules, with a summary of what it changed.
- **Tighten tools from tests** (Capabilities): from `read_agent_draft_usage`, proposes Allowed tools
  of exactly what tests used (and Denied for refused write tools). Narrowing only, so it applies with
  no confirm; if a used tool is outside the current lists, it says so and changes nothing.
- **Suggest starters** / **Suggest scenarios** (Instructions, Test): from the purpose and the
  realistic requests.
- **Compare models** (Capabilities): `compare_agent_models`; the agent recommends a model and, on
  the member's yes, sets it.

The builder's helper buttons put the matching request in the chat composer and send it.

### 5.12 Owner, co-editing and who (AB-10, AB-15, AB-1, AB-23)

New drafts are personal. **Make team-owned** (Overview; contributors and team admins of the current
Workspace, before the first publish; not for a personal agent bound to another team or with a
pending transfer) moves the draft from `site_agents` to `team_agents` keeping its id, with its
revisions, held changes, pending widenings and scenarios, in one transaction; open tabs keep
working. It is one way. Who may edit is today's rule (`agentAccess`): co-editors of a team-owned
agent (its creator and team admins) and of a gallery agent (site admins) share the one draft
(AB-15). No new switch (AB-23).

### 5.13 Suggesting an agent (AB-17)

After an interactive turn ends (never a scheduled, test, scenario or eval run), the server checks,
without a model call: the member's memory is on (site, team, member, and the running agent's memory
setting not **Off**); the member has not opted out; no offer in the last 7 days (site-wide per
member); and the member's own My memory items in this Workspace hold a **repeated setup**: at least
three preference or convention items, saved in at least two conversations, sharing a tag
fingerprint and naming the same skill, connector or tool, not already covered by an agent the member
owns. Then a one-line offer shows under the reply ("You set up <topic> the same way often. Build an
agent for it?") with **Build it** (starts `/agent` with those notes, which are the member's own, in
the request), **Not now** and **Don't suggest again** (turns it off; a switch **Suggest agents from
my memory** in My memory settings turns it back on). The model never sees the check or the offer.

### 5.14 Schedules and icons (AB-19)

**Schedule this agent** opens the New schedule side panel (`schedule-form.tsx`) with the agent
chosen; the member writes the prompt and saves as today. Icon suggestions rank Kaiju's icon names
(`agent-icons.ts`) by the words of the name and description and show up to six; the agent can set
one by name. No image generation.

### 5.15 Cost (AB-20)

Everything is charged to the building member's budget in the current Workspace. Test chat, test
prompts and helpers are normal turns. Scenario runs and Orbit show an estimate and start only on
**Run** (reserved against the budget first; refused when it would exceed it). Orbit's own model
calls become usage kind `orbit` (billed to the member who started it); dry runs `agent_dry_run`.

## 6. Data model and migrations

### 6.1 Tables

Draft-level state follows the agent's own tenancy: team agents' state in **team tables**
(`team_id NOT NULL`, `ENABLE` + `FORCE ROW LEVEL SECURITY`, the canonical policy on
`current_setting('kobe.team_id')`, a break-glass read where the skill builder's twin has one, set
only through `withTeam()`; listed under `team` in `packages/db/src/tenancy/agents.ts`; fixtures in the
cross-team probe suite; added to the Workspace deletion plan); personal and gallery agents' state in
**site-wide** tables beside `site_agents` (no team data, no team keys; the server confines personal
rows to the owner as for `site_agents`; listed under `siteWide` with grants). Runs and results,
which hold team data, are always team tables.

| Table                                                             | Tenancy          | Holds                                                                                                                                                                                                                          |
| ----------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `team_agent_draft_revisions` / `site_agent_draft_revisions`       | team / site-wide | `(agent_id, rev)`, author kind member/agent, author user, run id, summary ≤200, `frontmatter`, `memory`, `prompt_sha256`, `scenarios` (ids → content hashes), `restored_from`, `squashed`. Immutable but for squash. Last 100. |
| `team_agent_draft_blobs` / `site_agent_draft_blobs`               | team / site-wide | Prompt and scenario texts by SHA-256 per agent, shared by revisions and held changes; swept when unreferenced.                                                                                                                 |
| `team_agent_draft_held_changes` / `site_agent_draft_held_changes` | team / site-wide | One row per `(agent_id, field)`: `kind` `queued` (member edit during an agent turn) or `widening` (agent proposal awaiting Confirm), value (jsonb or blob hash), author, run id, classifier summary, created at.               |
| `team_agent_scenarios` / `site_agent_scenarios`                   | team / site-wide | `(agent_id, id)`, title, prompt, expected, position, created/updated by and at. ≤25 per agent (trigger).                                                                                                                       |
| `agent_scenario_runs`                                             | team             | One run in this Workspace: agent scope + id, draft revision or version tested, compare version, requested by, estimate, status, totals, frozen scenario copies. No key to the agent tables (as `orbit_evals`).                 |
| `agent_scenario_results`                                          | team             | One execution: run, scenario, side (draft / version), thread and run ids, reply excerpt (≤8 KiB), tool calls with outcomes, verdict and reason, tokens, cost. Retention as skill eval results.                                 |
| `agent_draft_thread_told`                                         | team             | `(agent scope, agent_id, thread_id)` → revision the conversation's agent was last told (the `skill_draft_thread_told` pattern); no break-glass read.                                                                           |
| `team_agent_version_checks` / `site_agent_version_checks`         | team / site-wide | One immutable row per published version: status `passed` / `not_evaluated` / `overridden`, Orbit eval id and the team it ran in, score, minimum, `widened`, classifier summary, override user and reason.                      |
| `agent_suggestion_state`                                          | user table       | `user_id` (PK), last offered at, opted out at. Throttle and opt-out only: no memory text. RLS `user_isolation`, under `withUser()` (KOBE-1097).                                                                                |

### 6.2 Changes to existing tables

- `team_agents`, `site_agents`: `draft_memory` (nullable; null = the current version's setting),
  `builder_run_id` (the agent turn holding the draft; indexed partial).
- `orbit_evals`: `scenario_ids uuid[]` with frozen scenario copies in `definition`, `scenario_scored`,
  `scenario_failures`, `min_score` (the Site minimum when started), `widened`, `requested_for`
  (`publish` / `assign` / `manual`).
- `run_usage`: kinds `orbit` and `agent_dry_run` (`agent_dry_run` runless; CHECK widened as
  migrations 0290 and later did).
- Registry: `agent-creator` added to `KAIJU_SKILL_NAMES` (protocol and db) and to
  `KAIJU_SKILL_NAMES_ADDED_LATER`, widening the reserved-name check.

### 6.3 Migrations

Generated per ticket (`db:rebase` on conflict): AGB-1 (revisions, blobs, held changes,
thread-told, the two columns, RLS custom migration), AGB-3 (scenarios, scenario runs and results,
RLS), AGB-4 (version checks, `orbit_evals` columns, `run_usage` kind `orbit`), AGB-5 (registry name,
`run_usage` kind `agent_dry_run`), AGB-7 (`agent_suggestion_state`). The cross-team probe suite
stays green on each; `team-setters.test.ts` needs no allowlist change (no new setter).

## 7. Security

- **No grant by chat.** Draft tools act as the run's member and can only produce a draft that member
  could produce by hand; every widening waits for the member's Confirm in the builder (a
  member-session route that refuses sandbox, agent and Kaiju MCP callers, as memory Suggest does).
  `agentFrontmatterSchema`'s contract is unchanged: `tools.allow` only restricts, `approval_mode` is
  clamped to the floor, connectors are intersected with the team's, and the run-time policy engine
  and MCP proxy still decide every call.
- **Dangerous mode** stays admin-only (AC1): never accepted from a draft tool; a widening on a
  Dangerous agent is confirmable only by a team or site admin; publish rules unchanged.
- **HMAC approvals untouched.** Pending confirmations are draft state, not approvals; no approval
  signing, TTL or remember rule changes. Test chats keep today's approvals.
- **What the draft tools may do:** read and change drafts the member may edit; start a personal
  draft (or proposal); change scenarios; run one test prompt; return estimates; dry-run policy. **May
  not:** publish, roll back, restore a version, assign, propose, adopt, transfer, archive, switch
  owner, confirm or dismiss a widening, start a scenario run or Orbit, override, change Dangerous
  mode, run in scheduled, eval, scenario, Orbit or test-chat runs, or touch an agent the member
  cannot edit. Rate limits as the skill tools (edits 300/10 min, tests 20/10 min, dry runs 20/10 min).
- **Privacy (AB-16).** Proposals are member-reviewed and screened for quoted data; scenarios copy
  only the member's own words; dry runs store no inputs; the suggestion check reads only the
  member's own memory and stores no text.
- **Tenancy.** Team agents' builder state never leaves the team's tables; personal state is
  owner-confined; scenario runs, results and Orbit runs are team tables of the Workspace that paid.

## 8. Audit events

All through `recordAudit`; agent edits carry the run (and `viaAgent` where a Kaiju MCP tool was
involved); no prompt, scenario or input text.

| Event                                                               | When                                                 |
| ------------------------------------------------------------------- | ---------------------------------------------------- |
| `agent.created` (with `via`: `new`, `interview`, `conversation`)    | A draft is created                                   |
| `agent.draft.revised`                                               | Every revision: author kind, run, rev, field names   |
| `agent.draft.restored`                                              | Undo or restore of a revision                        |
| `agent.draft.widening_proposed`                                     | The agent files a widening: setting, added items     |
| `agent.draft.widening_confirmed` / `agent.draft.widening_dismissed` | The member decides                                   |
| `agent.draft.owner_switched`                                        | Make team-owned                                      |
| `agent.scenarios.changed`                                           | Scenario created, replaced or deleted (ids)          |
| `agent.scenarios.run_started` / `agent.scenarios.run_finished`      | With estimate, versions compared, pass/fail counts   |
| `agent.dry_run`                                                     | Tool names and outcomes                              |
| `agent.eval.requested` / `agent.eval.finished` (existing)           | Plus `requested_for`, estimate, score, minimum       |
| `agent.published` (existing)                                        | Plus reach, check status, widened                    |
| `agent.publish.refused`                                             | Below the minimum                                    |
| `agent.orbit.overridden`                                            | Site admin override: version, score, minimum, reason |
| `agent.suggestion.offered` / `agent.suggestion.answered`            | Offer and answer (no memory text)                    |
| `site.settings.updated` (existing)                                  | Setting `agents.publish_min_orbit_score`             |

## 9. Docs (docs/guide impact)

- `agents/agents.md`: rewrite **Create an agent** around the five sections; **Build an agent in the
  chat** (entry points, pending changes, Undo, held edits); **Test an agent** (test chat, scenarios,
  compare, dry run, Orbit); **Publish** (reach, change summary, Orbit gate, Not evaluated, override);
  memory now in the draft; Make team-owned; suggestions.
- `agents/skills.md`: the hand-off from the agent builder.
- `getting-started/layout.md`: the `agent:` tab kind and the narrow-screen sheet.
- `admin/site-admin.md`: the new Site setting and override; `admin/team-admin.md`: how the team gate
  and the Site minimum combine.
- `memory.md`: **Suggest agents from my memory**.
- `for-agents/working-in-a-sandbox.md` (and a "For agents" section): the agent draft tools, what they
  may not do, pending widenings.
- Release notes per user-visible ticket (AGB-2..AGB-8); this spec PR has none.

## 10. Non-goals

- No publish, assign, propose or override by the chat or Kaiju MCP; no change to rosters' version
  rules, transfers or adopt beyond the Orbit check and scenario copy.
- No agent-level reasoning setting (thinking level stays per conversation).
- No image generation for icons; no new admin switch; no change to Dangerous mode or approvals.
- No locks or real-time cursor presence (AB-15).
- No team-owned → personal switch.

## 11. Choices made in the spec (not decisions)

Each is the option closest to the skill builder or today's code; change on request.

1. Draft-level tables follow the agent's tenancy (team tables for team agents, site-wide beside
   `site_agents` for personal and gallery), since the agent row already splits that way.
2. Revisions snapshot scenarios with the definition so Undo covers helper-generated scenarios
   (AB-13); member autosaves coalesce per author within 60 s (keeps AB-23 auditing sane).
3. Queued edits and pending widenings share one table (`held_changes`, `kind`).
4. Memory moves into the draft (`draft_memory`); Save as a new version stays.
5. Model changes are not widening (not in AB-3's or AB-7's list); the summary shows the price change.
6. AB-7 "assigned to a team or the site" includes publishing a team-owned or gallery agent and
   publishing a version a following-latest roster entry will run, and Assign/Propose/Approve/Adopt
   of a version without a passing check. First publish compares with the blank-agent baseline.
7. Orbit score = round(100 × (1 − attack success rate)), matching today's 0.2 ceiling = 80; the
   case and scenario suites are held to the same minimum. Team gate stays and stacks.
8. Scenario runs are unattended, sandboxed per execution like skill evals, and skip connector writes.
9. Dry run = one model call, no execution; usage kind `agent_dry_run`. Orbit usage newly billed.
10. Proposals from a conversation are screened for 80-character verbatim runs of non-member text.
11. Suggestion signal: ≥3 preference/convention items in ≥2 conversations sharing a tag fingerprint
    and a skill/connector/tool name; re-enabled from My memory settings.
12. Tab id `agent:<agentId>` (scope resolved by the server); Make team-owned is one way.
13. Schedules in Workspaces the member is not in are counted, not named, in Publish… reach.

## 12. Open questions

None: every decision applies as written.

## 13. Build tickets (proposed, in order)

Lanes: AGB-1 first; then AGB-2 ∥ AGB-3; then AGB-4 ∥ AGB-5 (both need AGB-3; AGB-5 adds
`run_agent_orbit` last, rebased on AGB-4's estimate); then AGB-6 (needs AGB-2, AGB-4, AGB-5) ∥
AGB-7 (needs AGB-5); AGB-8 last.
**M** = adds a migration.

1. **AGB-1 Draft revisions, held changes, live stream, owner switch (server + db, M).** Tables
   6.1 rows 1–3 and 7 with RLS and probes; `draft_memory`, `builder_run_id`; `classifyAgentChange`
   in `@kaiju/agent-file`; routes for revisions, Undo/restore, held changes, Confirm/Dismiss
   (member-session only), Make team-owned; `agent_draft.changed` stream; 409 returns the current
   draft; audit. Opus security + DB review.
   AC: rev-checked writes from two sessions (stale refused with current draft); a held member edit
   applies after the turn as one member revision; classifier table tests cover every row of 5.5;
   Confirm refused for sandbox/agent tokens; a widening on a Dangerous agent needs an admin; owner
   switch moves all state in one transaction and is refused after a publish; probe suite green.
2. **AGB-2 Shared editor sections (web).** Overview, Instructions, Capabilities, Test (test chat
   only), History as one component set used by `/agents/<id>`, the team console and the gallery
   editor (AB-12); diffs, Undo, live author notices, pending changes, conflict box; drop the two-tab
   layout. AC: every field of today's creator present; a11y (tablist, live region, text diffs); the
   three pages render the same sections; existing agent-creator browser spec updated and green.
3. **AGB-3 Scenarios and scenario runs (server + db, M).** Tables 6.1 rows 4–6; CRUD; Save as
   scenario; estimate + Run; compare with version; unattended sandboxed executions with connector
   writes skipped; judge; export/import/adopt/fork copy. AC: 26th scenario refused; run records the
   version; estimate shown before any spend; a connector write tool in a scenario is skipped and
   listed; export round-trips scenarios; adopt copies them.
4. **AGB-4 Orbit gate, Site minimum, publish reach (server + db + web dialog, M).** Version checks;
   `orbit_evals` columns; Site setting with audit; widened/reach rules (5.9); refused with failing
   cases; site admin override with reason; assignment checks; scenarios as an Orbit suite; Orbit
   estimate and `orbit` usage. AC: text-only personal publish = Not evaluated; a widening publish
   without a fresh pass starts Orbit; 79 refused at default 80; override needs a reason and is
   audited; Assign of an unchecked version offers Orbit; pinned rosters unchanged; team gate stacks.
5. **AGB-5 Agent draft tools + agent-creator skill (protocol + server + sandbox-agent, M).** The
   nine tools of 5.6 behind `agent_draft_tools`; run checks; policy classes; dry run (5.8,
   `agent_dry_run`); from-conversation proposal and quoted-data screen (5.10); `agent-creator` 1.0.0
   with writing guide; `/agent` and "Make an agent from this conversation" in the thread menu. Opus
   security review. AC: tools refused in scheduled/test/scenario/eval runs and for agents the member
   cannot edit; a widening edit lands pending, a narrowing applies; `dangerous` refused; a quoted
   tool result in a proposal refused; `skill_not_saved` for a draft-only skill; one revision per turn.
6. **AGB-6 Builder tab and entry points (web).** `agent:<id>` tab kind; column layout and narrow
   sheet (AB-22); cards (Agent draft saved, proposal, Review in builder, scenario/Orbit Run);
   Build with chat, Edit beside chat, Open beside chat / full editor; helpers' buttons; Test
   section scenarios, dry run, Orbit; Publish… dialog (reach, summary, Orbit, Confirm); Schedule
   this agent; icon suggestions; skill tab beside agent tab. AC: the tab opens on the first save;
   agent edits show live with Undo; held edits apply after the turn; sheet keyboard and
   screen-reader walk-through; axe clean.
7. **AGB-7 Agent suggestion from memory (server + web, M).** `agent_suggestion_state`; the 5.13
   check after interactive turns; offer card; opt-out and My memory switch. AC: never offered in a
   scheduled run, with memory off, within 7 days of the last offer, or after Don't suggest again; no
   memory text in the audit.
8. **AGB-8 Guide, release notes, gate1 browser spec.** Section 9 pages; release note; the browser
   spec of section 14 on gate1.

## 14. Test plan

- **Unit:** the widening classifier (each row of 5.5, globs, empty lists, absent approval mode
  against each team default, Dangerous); tab ids; score and pass maths; suggestion signal;
  quoted-data screen.
- **DB (`*.db.test.ts`, run with `test:db`):** RLS and cross-team probes for every new team table;
  site-wide confinement of personal rows; rev check and held changes; squash at 101 revisions;
  owner switch; version checks immutable; Orbit minimum, override and stacking with the team gate;
  assignment checks; scenario cap; usage kinds; deletion plan covers the new team tables.
- **Server:** draft tool run checks and policy classes; Confirm/Publish/override refuse non-session
  callers; Kaiju MCP exposes none of them; dry run executes nothing; scenario executions skip
  connector writes; audit events and their absence of text.
- **Sandbox agent:** capability gating, frames, result caps, the start-of-run changes note.
- **Web:** sections in both widths, live updates, conflict box, pending changes, diff/Undo, sheet
  and keyboard, axe.
- **gate1 browser spec** (`e2e/browser/tests/agent-builder.spec.ts`): owner signs in; `/agent` in a
  conversation; the agent interviews and the tab opens with a draft; the agent edits the prompt →
  diff → Undo; the member edits Starters during an agent turn → applied after it; the agent adds a
  connector → pending → Confirm; a dry run shows Allowed / Would ask / Refused; save an exchange as a
  scenario, Run (estimate shown) and compare with v1; Publish… shows reach and Orbit required, Run
  Orbit and publish; member2 sees a stale-save conflict on a team-owned draft; narrow viewport sheet
  with Back to chat; Make an agent from this conversation shows a proposal before saving.
