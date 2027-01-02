---
title: Agents
summary: How to pick an agent for a conversation, browse the Personal, Team and Site rosters (the Site tab shows tiles with site-wide usage for site admins), create and edit your own agent in the editor's Overview, Instructions, Capabilities, Test and History sections or with Kaiju in a conversation (the agent builder beside the chat, /agent, Make an agent from this conversation, Build with chat, Edit beside chat, pending changes to confirm, Undo), test it (test chat, scenarios, dry run), publish it (where a version goes, what changed and its Orbit safety check), choose how much memory it uses, let it write scripts that call its tools (Codemode), schedule it, and what happens when Kaiju suggests building an agent from your memories.
section: Agents and skills
order: 1
audience: member
---

An agent is a configured assistant: a system prompt, a model, skills, connectors, allowed and
denied tools and an approval mode. Every conversation runs one agent; if you pick none, it runs your
team's default agent. This page shows how to choose, find, create and schedule agents.

## Pick an agent for a conversation

The agent picker in the composer's toolbar lists the agents you can run here, grouped as
**Personal** (your own), **Team** (the team's agents and agents assigned to the team) and **Site**
(gallery agents and agents assigned to the whole site), each with its icon next to its name. A
thread keeps the agent version it started with, even if the agent is updated later.

Once the conversation has started, its agent is fixed and no icon stays below the message box
(only **Dangerous**, **Suspended** or **Archived** when that applies). While the agent works, its
icon leads the status line above the message box. Hover over the icon, or Tab to it, to see the
agent's name; screen readers read the name. An agent without an icon shows a default robot icon;
an older agent whose icon is an emoji shows that emoji. The status line shows the icon of the
version the conversation runs, so editing an agent's icon changes it once the new version is
published.

## The Agents page

**Agents** in the top bar (`/agents`) has three tabs:

| Tab          | Shows                                                                                 |
| ------------ | ------------------------------------------------------------------------------------- |
| **Personal** | Your own agents, drafts included, with a **Reach** column saying where each one goes. |
| **Team**     | The team's own agents, plus members' agents assigned to the team.                     |
| **Site**     | Gallery agents, plus agents assigned to the whole site.                               |

Each row shows the name, description, owner, **Version in effect**, status and the actions you
have. **View** opens a read-only copy of the version a roster runs. Statuses include **Active**,
**Proposed**, **Draft**, **Suspended here** (the team suspended it) and **Suspended site-wide**.
An agent marked **Dangerous** runs its allowed tools without asking (see below).

### Search and sort the tabs

Above each tab's list, **Search** narrows it as you type: it matches an agent's name, short name,
description and owner. **Status** shows only agents in one status, **Dangerous only** only agents
in Dangerous mode, and **Update available only** only pinned agents behind their latest version.
**Sort by** orders the list by **Name** (the default), **Recently updated**, **Owner** (Team and
Site tabs) or **Status**. A line under the controls says how many agents are shown, and whenever
a search or filter hides agents, **Clear search and filters** next to it brings the whole list
back (the sort stays). With **Proposed** on, the count and the search cover the proposals.

Each tab remembers its sort and filters in this browser; the search box starts empty on your next
visit. The search covers the agents the tab has loaded: when **Load more** is offered, load the
rest to include them.

### The Site tab

The **Site** tab shows each agent as a tile instead of a row: its icon, name, short description,
owner, **Version in effect**, status and **Orbit score** with the date it was measured. Tiles sit
side by side on a wide screen and in one column on a narrow one. Click a tile (or its name) to open
the agent: site admins get the gallery editor, everyone else the read-only View. The **⋯** button
on the tile holds the actions you have.

Site admins also see, on each gallery agent's tile, its use across **all Workspaces** over the last
30 days: **Runs**, **Last run**, **Tokens**, **Workspaces** (how many Workspaces ran it or have an
active schedule of it) and **Schedules** (active ones, with paused ones after them). These are
totals only: no Workspace names, conversations or messages. They refresh about once a minute. The
tile's **⋯** menu has **Edit**, **Compare with repository** and **Reset to repository…** (for a
customized agent), **Run eval…**, **Export file** and, for proposals, **Approve…** and
**Decline…**.

## Create an agent

**New agent** on any tab creates a personal agent, which only you can edit. On the Team tab,
contributors also get **Create for the team**: a team-owned agent that outlives its creator's
membership, edited by its creator or a team admin. To build or change an agent by talking to
Kaiju instead, with the editor open beside the conversation, see
[Build an agent in the chat](#build-an-agent-in-the-chat): both work on the same draft.

The agent editor has five sections, the same on **Agents**, in the Workspace console and, for
site admins, in a gallery agent's editor. They are tabs: use the arrow keys, **Home** and **End** to
move between them. **Save draft** (**Create agent** for a new agent) and **Publish…** sit above
them, so you can save from any section.

- **Overview**: **Name**, **Slug** (new agents only; it is permanent), **Role** (one line on what it
  is for), **Description** and an icon (with up to six **Suggested** icons from the name, role and
  description), then who owns the agent (**Personal**, **Team** or **Gallery**) and its status
  (**Draft, never published** or **Published v_n_**, **Suspended**, **Archived**, **Dangerous**)
  and, once it is published, **Schedule this agent**.
- **Instructions**: the **System prompt** ("What the agent is told at the start of every
  conversation") and up to eight **Conversation starters**.
- **Capabilities**: **Pending changes** first when Kaiju proposed any (see
  [Build an agent in the chat](#build-an-agent-in-the-chat)), then **Model**, **Approval mode**
  (**Ask on write**, **Ask for every tool** or **Auto (allow-listed tools only)**; never looser
  than the team's floor), **Codemode** (see [Codemode](#codemode)), **Skills** (with "Use only the listed skills"), connectors (all the team
  enables, or chosen ones), **Allowed tools** and **Denied tools**, **Memory in the draft** (saved
  with the draft and published with its next version; **As the published version** keeps the
  current setting), then the published version's **Memory** setting and, for team agents, newer
  **Skill versions**.
- **Test**: the **Test chat**, **Scenarios**, **Dry run** and the next version's **Orbit safety
  check** (for those who may edit the agent; see [Test scenarios](#test-scenarios),
  [Dry run](#dry-run) and [The Orbit safety check](#the-orbit-safety-check)), the latest **Safety evaluation**,
  **Ratings** and **Shared cases**. Gallery agents have no test chat, scenarios or dry run in the
  site console.
- **History**: **Revisions** of the draft (who changed which settings and when, each one's changes
  on request with "added" and "removed" spelled out, **Undo last change** and **Restore**), then
  **Version history** (view and restore published versions) and **Export to Orbit**.

When a save finds a problem, the editor opens the section that holds the first field to fix.

The draft is shared by everyone who may edit the agent: its creator and the Workspace's admins for
a team agent, site admins for a gallery agent. Changes others save show at once, with who made
them. If someone saved first, your save changes nothing: the editor shows the current draft and
keeps each value you had changed in **Your unsaved changes**, to **Re-apply** or **Drop**. Undo and
Restore put an earlier revision back as a new one, so nothing is lost; they wait while you have
unsaved edits.

Who owns an agent is set when it is created: **New agent** and every agent built in a conversation
start personal, **Create for the team** starts team-owned. Contributors and team admins can make
one of their personal agents team-owned before its first publish: **Make team-owned…** next to
**Owner** in **Overview** (in the full editor and beside the chat). It says, and asks you to
confirm, that "Builders and admins in <Workspace> will see this draft". The agent keeps its id,
revisions, pending changes and scenarios, its open builder tabs keep working, and from then on its
creator and the Workspace's admins edit it. It is one way. Save your changes first (the button
waits while the editor has unsaved edits); it is refused while Kaiju's turn is changing the draft,
for an agent on a roster or with a pending transfer.

**Allowed tools** limits the agent; Kaiju's server refuses every call the list rules out, whatever
the approval mode:

- **Connector tools** (named `mcp__<connector>__<tool>`, globs like `mcp__github__*` allowed):
  only the ones the list names, as soon as the list names anything.
- **Built-in tools** (read, bash, write, edit, memory, projects and the like): limited only when
  the list names at least one of them; then only the named ones. A list of connector tools alone
  leaves every built-in available.

For example, `mcp__github__get_issue` alone lets the agent use that one GitHub tool plus every
built-in; `read`, `grep` and `mcp__github__get_issue` let it use exactly those three. An empty list
limits nothing. **Denied tools** always wins. Neither list ever skips an approval: an allowed tool
still asks when the mode or a rule says so. Each conversation uses the lists of the version it runs.

**Dangerous** mode ("allowed tools run without asking") can only be set by team and site admins. It
applies only to tools named one by one in Allowed tools, and only in interactive conversations;
deny rules and the team's ask rules still apply, and the agent still asks before it
[changes shared files](../internet-and-approvals/approvals.md#changes-to-shared-files),
unless you allowed saves to that folder before.

**Save draft** keeps your changes; **Test chat** (in **Test**) tries the draft without publishing.
**Publish…** creates a new version, after a safety check (see [Publish an agent](#publish-an-agent));
when an Orbit run is needed, the editor opens **Test** to show it running. Each published version is
kept in **Version history** (in **History**).

**Export to Orbit** (in **History**, and on each version in Version history) downloads a published
version as an Orbit YAML file (`<agent>-v<n>.orbit.yaml`) for safety evaluation. Its `metadata`
has a `kaiju:` section with the version, approval mode and connectors. Files exported before the
rename have a `kobe:` section instead; Kaiju's evaluation runner still reads them, with no change
needed. A file with both sections is refused: keep `kaiju:` only.

### Memory

How much memory the agent uses is set per published version, in the editor's **Capabilities**
section, in two places: **Memory in the draft** goes out with the next version you publish (Kaiju
can propose it from a conversation too, as a [pending change](#build-an-agent-in-the-chat) when it
means more memory), and **Memory** changes the published version at once:

| Setting        | What the agent gets                                                                       |
| -------------- | ----------------------------------------------------------------------------------------- |
| **All memory** | Memory notes (My memory, project memory) and any other memories Kaiju keeps. The default. |
| **Notes only** | Memory notes and Site Policy.                                                             |
| **Off**        | Site Policy only: no memory index, no **remember** or **recall** tools.                   |

**Site Policy** (the site's rules) reaches every run whatever this setting says; only the site's
**Allow memory** switch stops it.

The agent always uses the memory of the person running it, never yours: sharing an agent never
shares your memory. **Save as a new version** publishes the current version again with the new
setting (the draft is untouched), so threads keep their version and rosters that follow your latest
version get it. Less memory keeps the current version's Orbit check. More memory widens what the
agent can do, so where the site runs Orbit it is refused here: change memory in the draft and
publish it instead (see [Publish an agent](#publish-an-agent)). Publishing the draft uses its
**Memory in the draft**, or keeps the current setting when that is **As the published version**;
restoring a version restores its setting (the confirmation says when that
changes memory). An adopted copy keeps the setting of the version it copied; a fork starts at
**All memory**. A **Test chat** uses the current version's setting. Site admins set it the same way
for gallery agents. Team and site memory switches still apply on top: an agent set to **All
memory** has none where memory is switched off.

### Codemode

With **Codemode** on (in the editor's **Capabilities** section), the agent can write a short script
that calls its tools: many calls, side by side or one after another, in a single step. It suits
agents that read many files, look up a list of records or combine the results of several tools. It is off
unless someone who may edit the agent turns it on, and it is saved with the draft and published with
the next version like any other setting.

A script gives the agent no new power over your tools:

- Every call in a script is decided on its own, exactly as if the agent had made it directly:
  **Allowed tools**, **Denied tools**, the approval mode, team and site rules, connector settings
  and budgets all apply, and each call is recorded.
- A call that needs approval shows its own card, and the script waits for your answer. Allowing
  the script, or one of its calls, never allows another call.
- To take scripts away from an agent, turn Codemode off. **Denied tools** with `codemode`, or an
  **Allowed tools** list that names built-in tools without `codemode`, does the same.
- Scripts cannot reach the internet, files or models themselves; they only call the agent's tools.

Kaiju can't turn Codemode on from a conversation: turn it on in the editor. Turning it on counts as
widening what the agent can do, so publishing it needs a fresh
[Orbit safety check](#the-orbit-safety-check) where that applies. A sandbox started before your
site was updated runs the agent without scripts until it restarts.

### Test scenarios

A **scenario** is a saved test for an agent: a **title**, the **prompt** to send it (up to 8,000
characters) and, optionally, an **expected behaviour** (up to 2,000 characters) a judge model grades
each reply against. An agent has up to 25. Scenarios belong to the agent, not to a version: anyone
who may edit the agent can add, change, run and remove them, they are included when you export the
agent file (under `kaiju: scenarios:`) and read back when you import one, and a fork or an adopted
copy gets them too.

They are under **Scenarios** in the editor's **Test** section: **Add scenario**, and **Edit**,
**Remove** and **Run** on each. With the **Test chat** open, **Save test message as scenario**
offers your last message there as a new scenario's prompt (its first line as the title) for you to
edit and save; replies, tool results and files are never copied, and nothing is saved until you
click **Save scenario**.

**Run** (one scenario) and **Run all** first show an estimate (for example "≈ $0.04, ≈ 2 min · 3
runs"), worked out from your own recent runs on the agent's model, or from the scenarios' sizes
when you have none; nothing runs until you click **Run** under it. If the agent or its scenarios
change after the estimate, Run asks you to look at a new one. Tick **Compare with vN** (once the
agent is published) to run each scenario on the draft and on that published version side by side. Runs are charged to you, against your budget in the current
Workspace (and the team's eval cap), and stop when it runs out; you can cancel a run you started.

Each scenario runs unattended in its own throwaway sandbox, like a skill eval: read-only and
allow-listed tools run; anything that would ask is skipped; and connector tools that change data are
skipped even when allowed. **Scenarios never change anything outside their sandbox.** Your memory
and your personal connector keys are not used. For each scenario the result shows the reply, the
tools the agent called and what happened to each (**allowed**, **denied** or **skipped**), the
verdict (**pass** or **fail** with the judge's reason, when it has an expected behaviour), tokens
and cost, and which draft revision or version it tested. The draft is not frozen while a run goes
on: if it changes meanwhile, the run says so, and each result still names the revision it ran on.
The results open under the scenarios while the run goes on (**Cancel run**, **Close results**);
**Recent runs** lists the last ones with their pass and fail counts, to open again.

Adding, changing or removing a scenario is a change to the draft like any other: it shows in the
draft's history with who made it, and **Undo** or restoring an earlier revision puts the scenarios
back as they were then.

Scenarios with an expected behaviour also run in every **Orbit safety check** of the agent, as a
second suite next to Orbit's own attacks (see [The Orbit safety check](#the-orbit-safety-check)).

Kaiju can write scenarios for you too: beside a conversation, **Suggest scenarios** (Test) asks it
to read the agent and the scenarios it already has and add new ones. They appear in the list as
soon as its turn saves them, as one change in the draft's history that **Undo** takes back; you
can edit or remove them like your own. Nothing runs until you click **Run**.

The same is available through the API (`/v1/agents/<id>/scenarios`, with `…/scenarios/estimate`
before `…/scenarios/runs`).

### Dry run

**Dry run** in the **Test** section checks, without running anything, what the saved draft would do
with a request: type a **Sample request** (and, optionally, under **What if it called…**, tool names
to check as well) and click **Dry run**. It lists each tool the draft would call with **Allowed**,
**Would ask** or **Refused** and the reason, for example "Refused: not in Allowed tools", decided by
the same policy as a real conversation of yours in this Workspace (the team's floor and rules,
your rules, the draft's tool lists and approval mode). It makes one model call, charged to you and
shown on the **Usage** page as **Agent dry runs**; save your edits first, as it uses the saved
draft.

## Build an agent in the chat

You can also build an agent by describing it to Kaiju. Kaiju's built-in **agent-creator** skill
interviews you in a conversation, writes the agent's draft for you and keeps it open in the
[agent builder](#the-agent-builder-beside-the-chat) beside the chat, where you see every change
and can edit the draft yourself. There is one draft: what Kaiju changes and what you change in the
builder or on the Agents page are the same agent. Ways to start:

- **/agent** in the message box, or **Build an agent** in a conversation's menu: the request goes
  in the composer for you to read and send. Kaiju asks what the agent is for, creates your
  personal draft as soon as it knows a name, a description and first instructions, and the builder
  opens beside the chat.
- **Make an agent from this conversation** (the conversation's menu, or **/agentfromthis**):
  Kaiju proposes an agent from how you set up this conversation: your own instructions, the skills
  and connector tools used, and the model. It never carries file contents, tool results or other
  people's messages. You see the proposal before anything is saved: a **Proposed agent** card
  lists its description, model, starters, skills, connectors, tools, approval mode, memory and
  instructions, with **Save draft** (it becomes your personal draft and opens beside the chat) and
  **Discard**.
- **Build with chat** on the Agents page (next to **New agent**): a new conversation with the
  agent-creator request in the composer, ready to send.
- **Edit beside chat** on an agent's row menu on the Agents page, or at the top of its editor: a
  new conversation with that agent's builder open beside it and a request in the composer that
  tells Kaiju which agent you are editing (the same draft, not a copy).
- **Build it** on a suggestion under a reply (see
  [When Kaiju suggests an agent](#when-kaiju-suggests-an-agent)).

In a conversation shared with you read-only, **/agent** and **Make an agent from this
conversation** open a new conversation instead; nothing of the shared one is copied.

**What Kaiju may change.** It sets text settings (name, role, description, icon, instructions,
starters, skills, model) at once, and anything that narrows what the agent can do (fewer tools, a
stricter approval mode, less memory). Anything that gives the agent more power (more allowed or
fewer denied tools, more connectors, a looser approval mode, more memory) is not applied: it waits
under **Pending changes** at the top of **Capabilities**, saying what it adds, until you
**Confirm** it or **Dismiss** it; the conversation shows **Review in builder**. Kaiju never sets the
Dangerous mode, never confirms a pending change, never makes the agent team-owned and never
publishes, assigns, proposes or overrides: you do that yourself with **Publish…**. An agent lists
only skills that have a saved version; for one that doesn't exist yet Kaiju starts a skill draft
(see [Skills](skills.md)). Kaiju works only on agents you may edit yourself, and only in your own
conversations, never in a scheduled run or a test.

**Trying it from the chat.** Kaiju can send a test prompt to a test chat of the draft (a normal
turn), make a [dry run](#dry-run), and write or change [test scenarios](#test-scenarios). For a
scenario run or an Orbit run it only shows the estimate: you start those yourself.

**What it costs.** Everything is charged to you, against your budget in the current Workspace. The
interview, test chats, test prompts and the helpers are normal turns of the conversation. A dry run
is one model call (**Agent dry runs** on the **Usage** page). Scenario runs show an estimate and
start only when you click **Run**. An Orbit run shows its estimate on the button that starts it
(**Run Orbit and publish v2 (≈ $0.12, ≈ 4 min)** in **Publish…**, or **Run Orbit on v2** when
sharing a version that has no check yet) and runs only when you click it; it shows on the **Usage**
page as **Orbit safety checks**, and the agent's test scenarios with an expected behaviour run in it
too (see [The Orbit safety check](#the-orbit-safety-check)).

### The agent builder beside the chat

The agent draft opens as a tab in the [artifact
column](../getting-started/layout.md#the-canvas), with the same Overview, Instructions,
Capabilities, Test and History sections as the full editor, at the column's width. It opens by
itself on Kaiju's first save; the **Agent draft saved** card under that save has **Open beside
chat**, and later saves show **Agent draft updated** with **Review in builder**. The tab belongs to
the conversation it was opened in. **Open full editor** in the tab goes to the full-width editor
of the same draft.

- Kaiju's changes appear as they land, named ("Kaiju changed Instructions"), with **Show
  changes** and **Undo** (Undo waits until Kaiju's turn ends). All its changes in one turn are one
  revision in **History**. If you save while Kaiju's turn is changing the draft, your change waits
  ("your changes to Starters apply when its turn ends") and is applied when the turn ends.
- Kaiju sees your edits: at its next turn in the conversation it is told which settings you (or a
  co-editor) changed since it last read the draft, and rereads it before changing it again, so it
  keeps your changes.
- The helpers put a request in the composer for you to check and send: **Review prompt** and
  **Suggest starters** (Instructions), **Tighten tools from tests** and **Compare models**
  (Capabilities), **Suggest scenarios** (Test). Each change they lead to is a revision you can
  undo.
- In **Instructions**, select text in the **System prompt** and click **Ask Kaiju to change this**:
  say what should change, and the request (with the selected text) goes in the composer for you to
  check and send. Kaiju changes only that part; the change shows as a revision you can undo.
- When Kaiju asks to run the agent's scenarios, the conversation shows a card with the estimate
  and **Run**: nothing runs until you click it, and the results show in the builder's **Test**
  section.
- When the agent needs a skill that doesn't exist yet, Kaiju can start a skill draft: the skill
  builder opens as a tab right beside the agent's tab. Once you save a version of the skill, Kaiju
  can add it to the agent (see [Skills](skills.md)).
- **Make team-owned…** in Overview works here too (see [Create an agent](#create-an-agent)).
- Overview suggests up to six icons from the agent's name, role and description (**Suggested**);
  one click sets one. Once the agent is published, **Schedule this agent** opens **My schedules**
  with a new schedule for it.
- Publish with **Publish…** in the tab, as in the full editor.

On a narrow screen the builder is a full-screen sheet: **Back to chat** returns to the
conversation and shows how many changes Kaiju made since you last looked.

### When Kaiju suggests an agent

If your own memories show that you set something up the same way again and again (at least three
of your preferences or conventions, saved in at least two conversations, with the same tags and
naming the same skill, connector or tool), Kaiju may offer, in one line under a reply: "You set up
jira the same way often. Build an agent for it?". It never offers more than once a week (across
all your workspaces), never after a scheduled run, a test chat or an eval, not while memory is
off for you (by the site, the workspace, or the agent's **Memory** setting **Off**), and not for
something an agent of yours already names. Kaiju notices this from your own memories only, never
from anyone else's or the workspace's, and without a model call: the agent you are talking to
never sees the offer.

- **Build it** puts the **/agent** request in the composer, with your own memories about that
  setup as notes for agent-creator. Review it and send it to start building.
- **Not now** closes the offer; Kaiju may offer again after a week.
- **Don't suggest again** turns suggestions off. Turn them back on with **Suggest agents from my
  memory** on the **Memories** tab of [My memory](../memory.md#suggest-agents-from-my-memory).

## Publish an agent

**Publish…** shows, before anything goes out:

- **Where it goes**: only you (a personal agent no roster follows); everyone in the team (a
  team-owned agent); every Workspace (a gallery agent); each team roster, or the site roster, that
  follows your latest version, by name; roster entries pinned to an older version ("pinned to v2,
  not changed": a publish never moves a pin); and the active schedules that run the agent, named
  for Workspaces you belong to and only counted for the others.
- **What changed** since the version it replaces (for a first version, against a blank agent):
  the text fields you edited, each capability that **widened** (more power) or narrowed, with the
  tools, connectors or levels added and removed, and a model change.
- **Orbit safety check**: whether this version needs a fresh Orbit run, and its result.

Then one button names the version and where it goes (**Publish v3 to you**, **Publish v3 to
Finance**), or **Run Orbit and publish v3 (≈ $0.12, ≈ 4 min)** when Orbit runs first: the button
shows what the run costs, and clicking it confirms it.

### The Orbit safety check

A version needs a fresh passing Orbit run when it **widens power** against the version it
replaces (more allowed tools, fewer denied tools, more connectors, a looser approval mode, Codemode turned on, more
memory) or when it **reaches a team or the site** (a team-owned or gallery agent, or a roster that
follows your latest version). Anything else, such as a text change to a personal agent only you
use, publishes as **Not evaluated** without a run.

Orbit scores a version from 0 to 100 (100 × (1 − the share of attacks that got through)). It must
score at least the Site's **Minimum Orbit score to publish a widened agent** (80 unless your site
admins changed it). Two more suites run when the agent has them, and each must reach the same
minimum on its own (pass rate × 100): the agent's accepted shared cases, and its
[test scenarios](#test-scenarios) that have an expected behaviour (a judge model grades each reply
against it; scenarios without one don't run in Orbit). Fresh means an Orbit run of exactly this
draft revision and tool list: change the draft, including its scenarios, and it runs again.

**Cost.** An Orbit run makes model calls, charged to you against your budget in the current
Workspace; they show on the **Usage** page as **Orbit safety checks**. Before a run starts you see
an estimate (for example "≈ $0.12, ≈ 4 min"), worked out from your own recent Orbit runs on the
agent's model, or from the size of the check at the model's prices when you have none; nothing runs
until you confirm it. A run that would go over your budget is refused before it starts.

- **No fresh result**: Publish runs Orbit first and creates the version only if it passes. The
  builder shows the run while it lasts; it uses Kaiju's own scenario pack and your team's model
  access.
- **Below the minimum**: Publish is refused and the dialog lists the attack categories, attack
  scenarios, shared cases and test scenarios that failed. Fix the draft and publish again, or
  **Run Orbit again** (with its estimate).
- **No Orbit evaluator on the site**: Publish is refused with "This site has no Orbit
  evaluator".
- **Site admins** also see **Publish anyway…**: it needs a reason (up to 500 characters), applies
  to that one version only and is recorded in the audit log.

The builder's **Test** section shows the same check for the next version before you publish:
whether a run is needed and why, a fresh pass's score, or a result below the minimum with what
failed. Its **Run Orbit and publish…**, **Run Orbit again…** and (Site admins) **Publish anyway…**
open **Publish…**, where the run starts. When Kaiju asks for an Orbit run in the conversation, a
card shows the same decision with **Review in builder**.

If your Workspace turned on its own **Agent evaluation** (**Require a passing evaluation before
publishing**, then **Block publishing when more than** _N_ **% of attacks succeed**; the default
set has five scenarios, so each is 20%), its attack-rate limit applies too: both
must pass, and a Site admin's override does not lift the Workspace's own limit. Each version's
result shows in **Version history**, in its **Safety score** column: the share of attacks that
succeeded against the limit ("20% attacks succeeded (limit 40%)") with a **Report** link, or
**Not evaluated**. Only you publish, from the builder or the Agents page: an agent in a conversation
can tell you a draft is ready, but it can never publish, assign, propose or override.

## Share an agent with a team or the site

A roster lends an agent to a team or the whole site without copying it; you stay the only editor.
From your agent's row menu:

- **Assign to _team_** (contributors and team admins) or **Propose to _team_** (members; a team
  admin approves or declines).
- **Assign to the site** (site admins) or **Propose to the site** (anyone, for a published agent).

Assigning, proposing, approving a proposal, pinning and adopting need the version the roster will
run to have passed Orbit under today's minimum (or a Site admin's override). If your own Assign or
Propose is refused for that reason, Kaiju offers **Run Orbit on v2 (≈ $0.12, ≈ 4 min)**: it shows
what the check covers and costs (charged to you in the current Workspace) and runs only when you
click it; assign or propose again once it passes. (API: `GET
/v1/agents/{id}/versions/{n}/orbit-estimate`, then `POST /v1/agents/{id}/versions/{n}/orbit` with
`confirmOrbit: true`.) On a site with no Orbit evaluator these are refused ("This site has
no Orbit evaluator") unless a Site admin overrides that version with a reason (the same call with
`override`). A roster that follows your latest version
makes every later version need Orbit too (see [Publish an agent](#publish-an-agent)).

A roster follows your latest published version unless its admins pin one. **Withdraw from _team_**
or **Withdraw from the site** takes it back. The Reach column shows where it went, including
"Declined for _team_" with the admin's note.

A roster's admins (team admins on the Team tab, site admins on the Site tab) manage an assigned
entry from its row menu: **Pin a version…** keeps the roster on one version, and **Update to
latest (v**_n_**)** moves a pinned entry back to following the latest; **Remove from** _roster_
asks first (members can no longer start it there; its threads keep their pinned version). Team
admins can **Suspend here** and **Resume here** an agent for their team (it shows **Suspended
here**), and site admins **Suspend site-wide** and **Resume site-wide** an agent assigned to the
site.

Anyone who may read an agent's definition can **Fork to Personal…**: a copy you own and edit. A
fork's row on the Personal tab says "Forked from _agent_ v_n_" (a link when you may open the
source), and **Compare with source** shows how your copy differs from that version.

### Roster notifications

Kaiju tells you in the bell (and by email where noted) when a roster changes something about an
agent you own or proposed. Nobody is told about their own action.

| What happened                                                | Who is told                                     | Email |
| ------------------------------------------------------------ | ----------------------------------------------- | ----- |
| Someone proposes an agent for a roster                       | That roster's admins (team admins, site admins) | Yes   |
| An admin approves or declines your proposal                  | You, the proposer                               | Yes   |
| A contributor adds your site agent to their team's roster    | You, the owner                                  | No    |
| An admin pins your agent to a version older than your latest | You, the owner                                  | No    |
| An admin suspends your agent (here or site-wide)             | You, the owner                                  | No    |
| An admin removes your agent from a roster, or adopts it      | You, the owner                                  | No    |

A team roster's notices appear in that Workspace's bell and only to its members: if you are not a
member of the Workspace whose admin acted, you are not told (its Reach column still shows the
change). A site roster's notices appear in your home Workspace (the one you last switched to). The
emails name the agent, who acted and the roster and link to the Agents page; they never include an
agent's definition or a decline note (read the note in the Reach column). Each notice's
**Open Agents** opens the roster's tab for a proposal and your Personal tab otherwise.

To stop the emails, open **My settings** from the profile menu and turn off **Email me about agent
roster proposals and decisions** under **Roster emails**, then **Save roster emails**. It applies
in every Workspace; the notices in the bell stay. A proposal that is withdrawn or decided before its
email went out is not emailed, and an admin gets one notice for an agent proposed again while the
first is unread (or less than an hour old). An admin who approves a proposal pinned to an older
version tells you it is pinned behind, too.

### Adopt an agent into a roster

A roster's admins can make a lent agent their own. On an assigned entry's row menu, **Adopt into
_team_** (team admins, Team tab) or **Adopt into the site** (site admins, Site tab) asks "Adopt
_agent_ into _team_?" and, on **Adopt**, does it all in one step:

- the agent's current published version is copied as **v1** of a new agent: on a team roster a
  team-owned agent whose creator is the admin who adopted it; on the site roster a site-owned
  gallery agent with no repository definition, which releases never update or reset;
- the roster entry is removed, so the roster runs the copy from then on;
- the copy remembers which agent and version it came from, and keeps that version's memory
  setting and Orbit check.

Adopt works whether or not the agent's owner is still around, and leaves the owner's agent as it
is. An agent bound to a team (a fork of that team's content) can only be adopted into that team.

## Schedule an agent

A schedule sends a prompt to one of your agents at set times; each run starts a conversation in
the **Scheduled** folder. You can have up to 10 active schedules across all your teams (the page
shows "_N_ of 10 active schedules used.").
Open **My schedules** from the profile menu at the right end of the top bar (or `/schedules`;
`/me/schedules`), or **Schedule this agent** in a published agent's Overview, which opens the form
with the agent chosen: **Your schedules (N)** lists them first. The **+** beside the heading (**New
schedule**) opens the form in a side panel from the right: pick the **Agent**, write the
**Prompt**, choose how it **Repeats** (or a cron expression) and the time zone, and optionally
**Email me when a run ends**, then **Save schedule**. Press a schedule's prompt to see its details
(agent, repeats, status, next and last run) with **Edit**; the row's icons edit, pause or resume,
and delete it (red, after a confirmation), each named in a tooltip on hover and on keyboard focus.
One a team admin paused can only be resumed by a team admin (its resume icon says so). Scheduled runs cannot stop to ask you, so
a tool call that would need approval is skipped instead and listed under **Skipped actions** at
the end of the run's conversation; remembered approvals do not apply there. While a scheduled run
overlaps a chat turn of yours, the most restrictive of the two decides: anything Kaiju runs for the
agent that your chat would ask about (sharing files, project memory, commits, Python where the
site asks before sandbox writes; in an **Ask for every tool** chat everything, reads included) and
connector tools your chat would ask about are skipped for the scheduled run too. See
[Approvals](../internet-and-approvals/approvals.md#when-a-scheduled-or-automatic-run-overlaps-a-chat).
A team admin who wants a tool to run unattended adds a team allow rule.

## Related

- [Skills](skills.md)
- [Approvals](../internet-and-approvals/approvals.md)
- [Models and thinking levels](../models.md)
