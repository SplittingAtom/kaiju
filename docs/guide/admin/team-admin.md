---
title: Team admin overview
summary: What team admins and contributors can do, and where each setting lives in the Team console (the home page's Needs your attention cards, active sessions with CPU and memory, the health and usage tiles, members, memory stewards, models, budgets, connectors, egress, memory curation with import and export, Site proposals and the Workbench preview, policy, agents and skills).
section: Team admin
order: 1
audience: admin
---

Each workspace is run by its team admins. They manage who is in the team, which models,
connectors and websites it can use, what its agents may do without asking, and how long it keeps
its data. This page is a map of the **Team console** for team admins, and of what contributors
can do.

## Roles in a team

| Role            | Can                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------- |
| **Member**      | Chat, use the team's agents, skills and connectors, read every project, keep personal files and memory. |
| **Contributor** | Everything a member can, plus build and publish team agents, publish team skills and create projects.   |
| **Team admin**  | Everything, plus run the Team console.                                                                  |

A workspace always has at least one team admin: the last one cannot be removed or demoted.
**Memory steward** is not a role but a grant on top of any of these roles (see below).
Contributors and members get no rights over the workspace's shared memory from their role. Project
roles (owner, editor, reader) are separate; team admins can do everything in every project. See
[Workspaces, My files and projects](../files/workspaces-and-projects.md).

## Open the Team console

Team admins see **Team console** on the Workspace Rail's top line (`/admin/team`). It acts on the active
workspace; switch workspace first to manage another.

While the workspace is scheduled for deletion, every Team console page opens with the banner
"This workspace is scheduled for deletion" and the date. The workspace is read-only until then: you
can see its settings, members and audit log, but nothing can be changed and no runs start, and the
Team console offers no way to stop the deletion. Only a site admin can cancel it, in Site console
› Teams; team admins cannot start a deletion either. Members download their own data with
**Export my data** in the chat's banner; Workspace memories can still be exported from
**Memory**. See
[When a workspace is deleted](../reference/retention-and-deletion.md#when-a-workspace-is-deleted).

### Needs your attention

The Team console's home page opens with **Needs your attention**: one card per queue that is
waiting for you, with how many items wait, how long the oldest has waited ("oldest 3 d ago") and a
**Review** link (or **Open**, for things to look at rather than decide) to the page that handles
it. When nothing waits it says **All clear**. The counts refresh every minute and when you come
back to the tab; the section links stay below. A card that says **Couldn't load this count** will
try again at the next refresh; the other cards are not affected.

You only see the queues your role lets you act on:

| Card                                 | Opens                                                 | Who sees it                     |
| ------------------------------------ | ----------------------------------------------------- | ------------------------------- |
| **Skill versions to review**         | Skill review                                          | Team admins                     |
| **Skills to promote to the Site**    | Skills (promotion requests)                           | Team admins                     |
| **Memory proposals**                 | Memory, **Proposals** tab                             | Team admins and memory stewards |
| **Memories to confirm for the Site** | Memory, **To the Site** tab                           | Team admins                     |
| **Internet access requests**         | Egress (requests the site admins decide are not here) | Team admins                     |
| **Agents proposed for the roster**   | Agents, **Team** tab                                  | Team admins                     |
| **Connectors failing their check**   | No link: site admins see which ones and fix them      | Team admins                     |
| **Budgets past the warning**         | Budgets (team or member budgets past 80 %)            | Team admins                     |
| **Schedules paused by Kaiju**        | Schedules (owner deactivated or agent unavailable)    | Team admins                     |

Members and contributors who are not memory stewards don't see the area. Requests you can't decide
yourself are not counted for you.

## Active sessions

The Team console's home page shows what is running in the workspace now: every member whose
sandbox is awake or who has a run queued, running or waiting for approval. Each row shows the
member, the agent (a team or gallery agent's name; "Personal agent" for a member's own agent;
"Default agent"), the state (**Running**, **Waiting for approval**, **Queued**, or **Idle,
hibernates in N min**), when the sandbox woke, and its CPU and memory against one sandbox's limit.
A line above the table totals the sessions and the CPU and memory of all the workspace's sandboxes
(the warm pool included) against the workspace quota.

Conversation titles are never shown: they belong to the member. Only team admins see the list, and
only for the active workspace. It refreshes every 20 seconds while the page is open, and pauses
while the tab is in the background. There are no actions here: a sandbox hibernates by itself once
it has been idle for the workspace's idle time.

**CPU and memory not available** means the cluster's metrics API cannot be read (it needs
metrics-server, which k3s includes; your operator can check the install guide's "Session
metrics"). The sessions are still listed. Numbers are the whole gVisor sandbox (the agent's
processes and the sandbox kernel), which is what counts against the limits.

## Health and usage

Below the active sessions, the Team console's home page shows **Health and usage**: a row of
tiles, each with figures for the last 24 hours and the last 7 days and a **Details** link to the
page with more.

| Tile                       | What it counts                                                                                                                                                   | Details                                     |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| **Conversations and runs** | Conversations with a run in the window, and the runs                                                                                                             | **Usage**                                   |
| **Failures**               | Failed runs and failed tool calls, each as a share of all of them                                                                                                | **Audit view**, filtered to run events      |
| **Tokens and spend**       | Model tokens and spend, and this month's spend against the workspace's monthly budget (a **Budgets** link)                                                       | **Usage**                                   |
| **Approvals**              | Tool calls that asked for approval, how many a person answered (allowed or denied; ones that ran out of time are not answers) and the median time to an answer   | **Audit view**, filtered to approval events |
| **Model provider errors**  | Model calls the provider (or the model gateway in front of it) answered with a server error or "too many requests", as a share of all calls, and which providers | **Usage**                                   |
| **Most used skills**       | The team and catalog skills its members' agents read most. Members' personal skills are never named here: they are theirs                                        | **Skills**                                  |

### Trends

Five tiles also lead with a trend: **Conversations and runs** (runs), **Failures** (failed runs),
**Tokens and spend** (spend), **Approvals** (approvals asked) and **Model provider errors**. Each
shows its total over the range, the change against the same number of days before it, and a
sparkline with one point per day (days without activity count as 0; the last point is today so
far). Days are calendar days in your browser's time zone, so the trend's 7-day total can differ
from the table's **7 d** figure, which counts the last 7 × 24 hours.

- **Range**: the **7d | 30d** switch above the tiles changes every sparkline at once. 7 days is
  the default; your choice is remembered for you on every device.
- **Change**: an arrow and a percentage, for example **▲ 39%**. Fewer failures or provider errors
  is shown in green and more in red; runs, spend and approvals are neither good nor bad, so their
  change stays grey. **new** means there were none in the period before, **0%** no change.
- **Each day's value**: point at the sparkline, or tab to it and use the arrow keys (Home and End
  jump to the first and last day, Escape hides the value). A screen reader reads the whole series
  and the change as text instead of the drawing.
- **Changing the range**: while the other range loads, the tiles stay on screen, dimmed, with
  **Loading 30 days…** (or 7) above them.
- **Time zone**: if the server cannot use your browser's time zone, the days are counted in UTC
  and a line above the tiles says so.

Each tile shows only to the team admins whose role opens its detail page. The figures come from
what Kaiju already records (runs, their tool results, model usage, approvals and budgets) and are
refreshed every minute while the page is open (they pause in a background tab). A tile that could
not be loaded says so; the others still show. The **Failures** tile's link opens the **Audit
view**'s run events (interrupted, cancelled and budget-stopped runs); a run that failed outright
is not an audit event, so the tile is where it is counted.

## Team

The Team console's lists work as in the Site console (see
[Lists, panels and row actions](site-admin.md#lists-panels-and-row-actions)): the list comes
first, its heading gives the count (**Members (8)**), the **+** beside it opens the form in a panel
from the right, and each row's actions are icons whose tooltip names the item; red ones ask first.

- **Members and roles**: **Members** lists who is in the team; change a role (pick it, then
  **Save**) or remove a member with the red **Remove** _name_ icon (your own row has **Leave**
  _workspace_ instead). The **+** opens **Invite to the team**, the same form as on
  **Invitations**. A removed member's
  checkouts are discarded, their sandbox is cleaned up and their connector keys for this workspace
  are deleted (a re-added member enters them again; their own credentials for all Workspaces stay
  theirs). Their own memories in the workspace are
  deleted 30 days later (unless they come back first or a legal hold covers them), with what
  Learn from this chat kept for them and the proposals and project suggestions they made; Workspace
  memories they wrote or a curator approved from their proposals stay. A member a site admin added from the
  Site console shows **Added by a site admin** under Joined; site admins can also change roles and
  remove members there. You are told each time (a notification naming the site admin and the
  member, and an email when mail is set up), and every such change is in **Audit** under the site
  admin's name, marked as made by a site admin. Team admins add people by invitation only.
- **Members managed by the identity provider**: with single sign-on, a membership that comes from
  your organization's app roles or groups shows **Managed by _provider_** under Role. You can't
  change its role or remove it here (the site refuses with "The identity provider manages this
  membership"): to take someone's access away, have them removed from the app role or group at
  the provider. The **Take over the membership of** _name_ icon makes the membership the team's
  own after a confirmation; from then
  on only team admins change it, even when the person's access at the provider changes. Another
  team admin takes over your own membership. **Show access mappings** lists the provider's
  mappings that target this team (read-only; site admins edit them). See
  [Single sign-on](single-sign-on.md#access-mappings).
- **Memory stewards** (on **Members and roles**): members who curate the workspace's shared
  memory together with team admins: they add, edit, archive and pin **Workspace memories**, the
  facts and conventions every member's agent can use. Any member can be a steward, whatever their
  role. **Memory stewards (N)** lists them; its **+** (**Make memory steward**) opens a panel where
  you choose the **Member**, then **Make memory steward**. The red **Take memory steward from**
  _name_ icon ends it after a confirmation (what they saved stays). Stewardship ends when the person leaves the workspace.
  Stewards open only the console's **Memory** page (see [Workspace memories](#workspace-memories));
  they can propose Workspace memories to the Site and endorse Site proposals but can't confirm
  them, change the memory switches, or do anything else a team admin does. Every grant and every removal is in **Audit** (`memory.steward.granted`,
  `memory.steward.revoked`).
- **Invitations**: **Open invitations** lists who was invited, with their role, by whom and until
  when (**Pending** or **Expired**). **Invite to the team** (the **+**, or the button under an
  empty list) asks for an **Email address** and a **Role**, then **Send invitation**; they join
  when they accept. The red **Revoke the invitation to** _email_ icon asks first.

## Workspace settings

| Page                    | What you set                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Models**              | Which models from the site catalog the team may use, and the team default.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Budgets**             | Daily or monthly dollar budgets for the team, a default member budget, and budgets per member: **Member budgets (N)** lists the members with a budget of their own; its **+** (**Set a member budget**) opens a panel to choose the member and the amounts (**Save member budget**), the pencil (**Edit the budget of** _name_) changes one and the red **Remove the budget of** _name_ icon removes it after asking (the default member budget then applies). Under **Team**, the team's own amounts and **Requests per minute** (at most the site's per-user rate; the page shows the rate in force as **Requests per minute per member**), then **Save team budget**. **Site** shows, in percent, how much of the site budget (set by site admins, every team's spend counts against it) is used. **This month by kind** splits the month's spend by kind of use, and **Team eval cap** sets a monthly cap (**Cap per month**, **Save eval cap**) on what skill evals and their judge may spend: at the cap new evals are refused and running ones stop; empty means no cap. A notice lists the enabled models without prices: dollar budgets don't cap them, token budgets do. Alert emails at 80% and 100% go to team admins, at most 20 a day per person across all workspaces ([Models](../models.md)). |
| **Connectors**          | Enable registered connectors and choose each one's exposure and the prompts members may use as / commands; choose whether members may use their Site credential and whether agents may read its resources; set the built-in **Kaiju** connector's level.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Egress**              | Enable domains within the site ceiling, answer access requests, and inject headers for a domain. A domain the site admins took out of the ceiling shows **Suspended (not in the site ceiling)**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **Git**                 | Connect git organizations on GitHub, GitHub Enterprise Server, Gitea or Forgejo, test them, set their access level and repository defaults, replace credentials, disconnect; see [Git organizations](git-organizations.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Policy**              | Team deny, ask and allow rules inside the site floor, remember limits, members' remembered approvals, and **Agent and kernel variables**: whether the agent sees string, bytes and container values when it reads an open Python file's Variables tab (follow the Site default, which is off; show; or withhold).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Memory**              | **Memories**: the workspace's memories, Site memories and Site Policy (see [Workspace memories](#workspace-memories)). **Proposals**: members' proposals to the Workspace. **To the Site**: the workspace's Site proposals, to confirm (team admins), endorse or withdraw (see [Memory](../memory.md#confirm-site-proposals-team-admins)). **Quality** (curators): queue health, how each memory is used with **Check this** and **Not used lately** flags, and Learn's numbers (see [Memory quality](../memory.md#memory-quality)). **Import and export**. **Workbench** (curators): preview which memories an agent would get for a prompt, for all members or one member (see [Workspace memories](#workspace-memories)). **Settings**: the workspace's memory switches (memory, project notes, memories, Workspace memories, Site memories in this workspace's runs, Learn from this chat, proposing to the Site; each also needs the site's switch; off deletes nothing; Site Policy applies whatever you set) and the workspace's learning model, with which model Learn uses now. See [Memory](../memory.md#switches-that-control-memory).                                                                                                                                                              |
| **Retention**           | How long the team keeps conversations after their last activity, within the site maximum; every night older threads are deleted for good with their messages, run history, uploads and artifacts. A longer period applies at once; a shorter one takes effect 7 days after you save it (members see a notice and can export their conversations first), and the page shows **Pending change** with **Cancel change** until then. Each member's Trash is emptied after 30 days whatever you choose; data under a legal hold is never deleted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Storage and history** | Bytes and objects per workspace and project, the object budget, how long project history is kept (**Project history kept**), how many projects a member may have mounted at once (**Projects mounted per member**, 1 to 1000), and **Rebuild a lost sandbox** for a member whose storage was lost with its server (it shows the last sync first); see [Storage limits](../files/storage-limits.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Follow-ups**          | **Suggest follow-up messages after each answer**: the conversation's model suggests three short follow-ups, shown above the message box until the next message. Off by default; each is a small model call charged to the member as follow-ups usage, skipped once any of their budgets is at 80 %, and never made for scheduled runs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Smart Starters**      | Turn on suggestion chips in new conversations (only while the site allows them), **Refresh now**, preview the suggestions and popular resources, **Hide** a suggestion and pin starters of your own; see [Smart Starters](../chat/smart-starters.md#for-workspace-admins). Under **Suggestions for attachments**, turn off (or on again) starters for what members attach to a new conversation, on by default; see [Suggestions for your attachments](../chat/smart-starters.md#suggestions-for-your-attachments).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

## Workspace memories

The **Memory** page's **Memories** tab is for the workspace's curators: team admins and memory
stewards. Anyone else who opens it reads only.

- **List and filters**: one scope at a time (**Workspace memories**, or **Site memories**, which
  you read but don't change here), filtered by kind, status (active, archived, superseded) and
  tag. The list's heading shows how many are listed, e.g. **Workspace memories (12)**. The tag
  filter matches the memories loaded so far; **Show more** loads more.
- **Add, edit, archive, restore, pin and tags**: the **+** beside the heading (**Add to Workspace
  memories**, also a button when the list is empty) opens the add form in a panel on the right;
  each memory's icons are **Edit** (opens the memory in that panel), **Pin**, **Archive** and,
  when archived, **Restore**, each named after the memory ("Archive: Invoices are approved…").
  Every save runs the same checks as everywhere
  else (secrets are refused, instruction-like text, personal data, unreachable links and
  near-duplicates are warnings you can save over, a contradiction of Site Policy needs **Save
  anyway**, which is recorded). Every change has **Undo**. A notice appears when the workspace
  holds 80% of its limit, and another when it is full.
- **Site Policy**: the Policy text every agent in the workspace is given in every run, read-only.
  Only Site admins change it.
- **Propose to Site** (on each active Workspace memory): proposes it to the Site with a
  justification (required). A team admin's proposal goes straight to the Site's curators; a
  steward's waits on **To the Site** for a team admin to confirm. See
  [Memory](../memory.md#propose-a-memory-to-the-site).

**Quality** (curators): read-only numbers, worked out when you open it; nothing is archived by
them. **Queue health** shows pending proposals and readers' project note suggestions, the oldest
waiting and the median time to a decision over 30 days. **How memories are used** lists each
active Workspace memory with the runs that received it, the runs among them with a thumbs down,
the last time it was received, and the flags **Check this** (over 30% thumbs down across at least
10 runs) and **Not used lately** (no run in 90 days, set by the site), with a **Show** filter.
**Learn from this chat** counts the last 30 days' learning passes: suggestions shown, saved,
edited before save, proposed, suggested to editors, dismissed, expired and still open. See
[Memory quality](../memory.md#memory-quality).

**Import and export** (curators):

- **Import**: paste or choose Markdown bullets (`- [fact] Invoices go out on the 1st #billing`:
  the kind in brackets, tags at the end), a CSV with the columns `statement,kind,tags,pinned`
  (tags separated by `;`), or a Kaiju export file, at most 200 rows. **Preview** checks every row
  with the save checks above and stores nothing; each row says what it is: **New**,
  **Near-duplicate**, **Conflicts with Policy**, **Blocked by Policy rules** (for example a
  Policy row outside the Site), **Secret: never saved**, **Flagged by checks** or **Can't be
  imported** (unreadable, or memories turned off). No model reads the file. A row holding a
  secret is never shown back, whatever else is wrong with it. **Import** saves the new rows only, all at once; add the
  others one by one, where you can save over a warning. If anything changed since the preview,
  nothing is saved and Kaiju asks you to preview again. Archived rows in a file count against the
  workspace's limit like active ones. Imports and exports are limited per person per minute.
  Imports are audited (`memory.items.imported`, counts only).
- **Export**: the workspace's memories as JSON (a Kaiju export, which imports again as it was) or
  CSV, optionally with archived and superseded ones. Statements, kinds, tags and pins only; never
  who wrote them or the conversations they came from. Every export is audited
  (`memory.items.exported`).

**Workbench** (curators: Team admins and memory stewards): which shared memories and notes an
agent would get for a prompt in this workspace, and why each memory is or isn't picked. It works
like the Workbench in My memory (see
[Why did the agent get (or not get) this memory?](../memory.md#why-did-the-agent-get-or-not-get-this-memory)),
with **Prompt**, **Agent**, **Project**, **Budget**, **Wait for meaning search**, **Preview** and
**Run recall**, plus **Whose view**:

- **All members**: what every member shares: Site Policy, Workspace memories, Site memories and
  project notes.
- **A member**: the same as one **Member** gets, with their role and their project access.

Personal memories, memories from all workspaces and personal notes are never shown here, not
even for **A member**, only counted, for example "3 personal memories, 1 memory from all
workspaces, 2 personal notes hidden. Members see their own in My memory › Workbench." **Change**
on a row edits a Workspace memory in place (same checks, **Undo**) and runs the preview again;
Site memories and Policy are changed in the Site console. The Workbench previews the active
workspace, and each preview counts against your limit of 20 a minute. A preview records nothing
and changes nothing.

Each registered connector on the **Connectors** page lists its tools in two columns with counts:
**Read only** (tools that declare themselves read-only) and **Write** (every other tool, including
one that declares nothing, which Kaiju treats as able to change data). The exposure still decides
what the team gets: while the saved exposure is **Read-only tools**, the Write column's tools are
marked **Not offered to the team (Read-only tools)**; choosing **Read-only tools** without saving marks them **Would
not be offered under Read-only tools**. A tool only an app may call (not the agent) is marked
**Not offered (app only)** under every exposure and cannot be ticked. Under **Chosen tools**, tick
tools in either column, or use **Choose all (N)** and **Clear all**. A connector with 12 tools or more
gets a **Filter tools** field (by name or title, "10 of 140 tools"); the buttons then read
**Choose all shown (N)** and **Clear all shown** and act on the filtered tools only, and each column
scrolls on its own. On a narrow window the columns stack. A tool changed upstream (its
description, inputs or risk hints) shows **Unavailable** until a site admin approves it again. A tool that opens an app card (an MCP Apps
`ui://` template) carries an **MCP-UI** badge; hover or focus it to see the template and whether a
site admin has approved it (an app that is not approved yet does not open).

**Members may use their Site credential.** A connector where each member uses their own key or
sign-in shows this switch once it is enabled (on by default). Members can set such a credential
once, for all their Workspaces, in **Profile → My connectors**. On, a member with no credential
for this Workspace uses their Site credential here; a member's credential for this Workspace
always wins. Off, members need a credential for this Workspace: a member without one sees "This
Workspace needs its own credential for this server." in **+** → **Connectors**, and Kaiju never
falls back to their Site credential. You never see a member's credentials or whether they have
one. Changing the switch is in the **Audit** log (`mcp.connector.team_changed`). The switch does not
apply to a connector whose key the organization provides.

**Agents may read its resources.** Once a site admin lets agents read a connector's resources
(documents, schemas and files its server publishes), an enabled connector shows this switch, on
by default. On, the Workspace's agents can list and read them, whatever exposure you chose:
reads only look, never change anything, and use each member's own access to the connector (or the
organization's key). Off, the Workspace's agents get none of its resources; its tools are not
affected. Without permission to manage connectors you see the switch but cannot change it.
Changes are in the **Audit** log (`mcp.connector.resources_team_changed`), and so is each read
(`mcp.resource_read`, with a hash of the address, never the address or the content).

**Prompts members may use as / commands.** An enabled connector whose prompts a site admin
approved lists them, each as its `/` command and title, all off at first. Tick the ones your
members may use and press **Save prompts**: they then appear in the composer's **/** menu. A
member fills in the prompt's fields and Kaiju puts its text in their message box; they read it
and send it themselves, and agents never call prompts. A prompt the server changes stops being
offered until a site admin approves it again, then comes back as you left it. Changes are in the
**Audit** log (`mcp.connector.prompts_team_changed`), and so is each use
(`mcp.connector.prompt_used`, without the fields' values or the text).

**App write grants.** An app (MCP Apps) may call its connector's read-only tools by itself; it may
call a Write tool only when you allow it. In the **Write** column, a tool that apps may call shows
one checkbox per app of the connector: **Allow _app_ to call this**. A grant lets that one app call
that one tool, for every member who has the app; another app of the same connector still cannot.
A tool that may delete or overwrite data (it says `destructiveHint: true`, or it says nothing,
which Kaiju treats as destructive) shows "May delete or overwrite data: …" with its annotations,
and ticking the box asks you to confirm. Clearing the box takes the grant back at once.

- A grant never widens the exposure: while the saved exposure is **Read-only tools**, or under
  **Chosen tools** without the tool ticked, the checkbox is off and disabled, and an existing
  grant does nothing until the tool is exposed again. Disabling the connector removes its grants.
- Deny and ask rules (yours and the site's) still win: an app cannot ask for an approval, so a
  tool with an ask rule is refused in the app.
- A grant ends by itself when a site admin approves a new version of the app's template, or a new
  input schema or new annotations of the tool, or when the tool or the app leaves the connector.
  Grant it again if you still want it.
- Granted calls are limited to 10 a minute per member and app (on top of the app's usual limit).
- Grants and revocations are in the **Audit** log (`mcp.app_grant.granted`,
  `mcp.app_grant.revoked`, with who and the before and after; `mcp.app_grant.cleared` when one
  ended by itself), and each app call records the grant that allowed it (`grantId`).

The **Kaiju** card on the **Connectors** page sets what agents may do with Kaiju's own admin tools
in this team: **Docs only** (the default), **Read** or **Read and write**. Agents always have the
docs tools. Admin tools act as the person in the conversation, within that person's permissions,
and every change asks them first. It works only while a site admin allows admin tools. See
[Admin from a conversation](admin-from-a-conversation.md).

Header injection on the **Egress** page adds a header, such as an API token, to requests the
proxy forwards to that domain, so the secret never enters a sandbox. Values are not shown again
after saving.

## Agents and skills

- **Team agents**: the team's roster on the Agents page (Team tab): approve or decline proposals,
  pin versions, suspend agents, see usage, and **Adopt into _team_** to make a member's assigned
  agent team-owned (see [Agents](../agents/agents.md#adopt-an-agent-into-a-roster)). Team admins
  edit every team-owned agent, alone or with its creator on the same draft, on the Agents page or
  in the agent builder beside a conversation (see
  [Build an agent in the chat](../agents/agents.md#build-an-agent-in-the-chat)); the built-in
  **agent-creator** skill that builds agents in a conversation can be hidden like any skill.
- **Default agent**: the agent new conversations start with.
- **Agent evaluation**: run a safety evaluation before every agent publish in this Workspace, and
  set the allowed attack rate. The Site's own minimum Orbit score applies on top for versions that
  widen power or reach a team or the site: both must pass (see
  [The Orbit safety check](../agents/agents.md#the-orbit-safety-check)).
- **Inventory**: the team's skills and connectors. Its **Agents** section links to the Agents page's
  **Team** tab, where the agents' usage, schedules and Orbit scores now are.
- **Schedules**: every member's scheduled runs; pause one, or resume one a team admin paused.
- **Skills**: access modes (required, on by default, available, hidden), the agents they reach and
  catalog installs. Workspace admins archive, rename or delete a team skill (the trash icon on its
  row, or **Delete skill** on its page) and restore a deleted one for 30 days under **Recently
  deleted** (see [Skills](../agents/skills.md#delete-and-restore-a-team-skill)).
- **Skills from connectors**: see [below](#skills-from-connectors).
- **Skill review**: approve or reject scanned skill versions; switch personal skills off for the
  team. No run uses a new team skill version until you approve it, and the same goes for a
  member's personal skill whose scan is not Pass. Pending versions are left out without a warning,
  so check the queue when a member says a skill does not load.

### Skills from connectors

Skills a site admin approved from a connector arrive with the connector: when the Workspace turns
the connector on (the connector's card says "Also adds _N_ skills from this connector"), its
approved skills are added **On by default** at the version the site admin approved last, and they
leave when the Workspace turns the connector off. They are listed under **Skills** →
**Skills from connectors** as _Connector_ · _skill_ with a **From connector** badge. You cannot
change their access or version, and you cannot install one where the connector is off.

- **Turn off in this Workspace** (with an optional reason) keeps a skill out of the Workspace. The
  choice is kept when the connector is turned off and on again, when the site admin approves a new
  version, and when the connector stops listing the skill and lists it again.
- **Turn on again** clears it and adds the skill back where its connector is on.
- When one of the Workspace's own skills has the same name, the connector skill is not added and
  its row says so: rename or archive your skill to get the connector's.

Members can still turn a connector skill off for themselves, and it loads only in runs where the
member can use its connector. Every addition, removal and turn off or on is in the audit view
(`skill.connector.*`).

## Let agents save to shared folders

An agent saving to a [shared folder](../internet-and-approvals/approvals.md#changes-to-shared-files)
asks the member each time. In **Auto** mode it can't ask, so the save is refused unless the Workspace
allows it on the **Policy** page:

1. Pick the effect **Allow** and the tool pattern `save_shared_files`.
2. Under **Agents may save to**, pick **All shared folders**, or one shared folder or project by name.
   For several folders, add a rule for each.
3. Press **Add rule**.

Agents then save there without anyone seeing the change first, so text in a file an agent reads could
make it copy something into that folder that others then read. Prefer named folders, and mind who can
read them.

- **All shared folders** includes folders made later. It never includes projects, not even the
  conversation's own project: name a project that saves directly to cover it.
- The rule is for **Auto** mode only. Other conversations still ask; members can
  [remember a folder](../internet-and-approvals/approvals.md#saving-to-a-folder-without-asking) for
  themselves.
- An agent saves only to folders attached to its conversation, and only where its member may edit.
- It counts only in runs that a message of the member starts: not when the agent goes on by itself after
  a connector's long-running task, and not in test chats.
- No allow rule lets a scheduled run save. While a member's scheduled run is going, their agents in
  **Auto** mode can't save either, because Kaiju can't tell which run a call came from.
- Deleting, renaming and moving always ask, so an **Auto** agent can't do them.
- Your deny and ask rules, the site's, and the site's approval floor win over it.

The list names the folder each rule covers, also after it was renamed. While a folder is archived
nothing can be saved there, and the rule counts again when it is restored. A rule for a deleted folder
does nothing; remove it. **Members' remembered approvals** on the same page shows the folder of each
remembered save too, and **Revoke** ends it from the next call.

## Governance

- **Audit view**: the team's audit events, in the log viewer: search, time presets, filters kept
  in the link, Follow for new events, export of the filtered view and a link to each event (see
  [Reading the audit log](audit-log.md)). Events recorded before the rename to Kaiju keep the
  tool and setting names of that time (`mcp__kobe__docs_index`); the view shows today's name next
  to each.
- **Usage**: spend by user, agent and model. Smart Starters refreshes are paid by the workspace,
  not by a member: their spend shows as its own **Smart Starters (Workspace)** line under users,
  never under the admin whose key carried the call, and counts against the workspace and site
  budgets only (no member's own budget, not even while the call is in flight).
- **Break-glass access**: when site admins had time-boxed, read-only access to this team, now and
  in the past. A banner tells members while it is active. When a site admin reads the portable
  preferences of one of your members under a site-level grant, each read also appears in your
  audit view as `governance.site_break_glass.read`. Team admins are not emailed about site-level
  grants; the audit view is where you see them.

## From a conversation

With the Kaiju connector at **Read and write**, most of this console can also be run by asking the
agent: change a role, send an invitation, approve a skill version, enable a domain, pause a
schedule, read usage or the audit log. Each change shows an **Admin change** card first and is
audited as you "via agent". Break-glass, retention, deletions, injected headers and the Kaiju level
itself stay in the console. See [Admin from a conversation](admin-from-a-conversation.md).

## What team admins cannot do

Team admins cannot approve tool calls for someone else, read members' private conversations or My
files, see members' connector keys, or go beyond the site's ceilings (models, egress, policy floor,
retention maximum). Those are set in the [Site console](site-admin.md).
