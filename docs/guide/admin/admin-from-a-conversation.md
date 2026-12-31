---
title: Admin from a conversation
summary: How team and site admins let agents read and change Kaiju's settings from a conversation through the built-in Kaiju connector, with an approval card for every change, read-only workspace and Site memories and memory previews for curators, audit "via agent" and what stays console-only (workspace deletion included).
section: Team admin
order: 2
audience: admin
---

Kaiju ships a built-in connector called **Kaiju**. Its docs tools let every agent read this guide;
its admin tools let an agent do Team console and Site console work for the person in the
conversation, such as "make Ana a contributor" or "show me this month's usage by model". This page
explains how to turn the admin tools on, what they can do and how Kaiju keeps them safe.

## What the agent acts as

The agent acts as **the person who owns the conversation**, with exactly their permissions: their
team role, their site role and grants such as Skill reviewer, never more. Each admin tool runs the
same server code as its console page, so the agent cannot do anything that person could not do in
the console. A member gets no team tools, a contributor only the skill installs list, and a team
admin all of the team tools; site tools need a site role (or the Skill reviewer grant for the
review tools). Memory stewards get the memory reading tools of their scope (see
[Memories](#memories-read-only)). If someone loses a role,
their next call already reflects it.

Teammates viewing a shared thread never act through it: only the conversation's owner is the
person, and only they can approve.

## Turn it on

Admin tools are off until two admins turn them on. The docs tools are on everywhere unless a site
admin switches the whole connector off.

1. **Site console → Settings → Kaiju connector** (site admins): **Off** (no Kaiju connector, not
   even the docs tools), **Docs only** (the default) or **Docs and admin tools**.
2. **Team console → Connectors → Kaiju** (team admins), once the site allows admin tools:
   **Docs only** (the default), **Read** (the agent may read the team's settings as the person) or
   **Read and write** (it may also change them, each change approved first). While the site is at
   Docs only, the card says so and admin tools stay off whatever the team chooses. Site tools
   follow the team's level too: a site admin gets them only in a team at Read (reads only) or
   Read and write.

The agent must also use Kaiju: the gallery agent Kaiju does (it uses every connector), and in the
agent creator you can add **kaiju** to an agent's connectors. Neither switch, nor the limits, can be changed from a
conversation: the agent cannot raise its own access.

In the composer, **+** → **Connectors** shows the Kaiju row with no checkbox ("Docs always on")
and a line saying which admin tools you have in this team.

## What the agent can do

Reads run without asking. Every change asks first (see below).

| Area                    | From a conversation                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Members and invitations | List members, change a role, remove a member; list, send and revoke invitations.                                                                                                                                                                                                                                                                                                                                |
| Connectors              | List the team's connectors, change a connector's exposure, disable one.                                                                                                                                                                                                                                                                                                                                         |
| Skills                  | List installs and the review queue; approve, request changes or reject a version.                                                                                                                                                                                                                                                                                                                               |
| Models and budgets      | Read and change the team's models, team budget and member budgets.                                                                                                                                                                                                                                                                                                                                              |
| Memory                  | Read and change the workspace's memory switches and learning model (`team_memory_get`, `team_memory_set`).                                                                                                                                                                                                                                                                                                      |
| Workspace memories      | Read only: list and show the workspace's memories (`team_memory_items_list`, `team_memory_item_get`), and preview which ones an agent would get for a prompt (`team_memory_preview`).                                                                                                                                                                                                                           |
| Egress                  | List domains and access requests; enable or disable a domain; decide a request.                                                                                                                                                                                                                                                                                                                                 |
| Git connections         | Read only: list the connected git organizations with access level, what the credential may do, health and token expiry (`team_git_connections_list`). Connecting and credentials stay in the console. The agents' git host tools are not admin tools: they come from the separate built-in git connector, which these switches do not affect ([Git organizations](git-organizations.md#agents-git-host-tools)). |
| Agents and schedules    | List the team's agents and schedules; suspend or resume an agent, pause or resume a schedule.                                                                                                                                                                                                                                                                                                                   |
| Usage and audit         | Read usage and the team audit log, page by page.                                                                                                                                                                                                                                                                                                                                                                |

With a site role, the agent can also work on the Site console: list, deactivate and reactivate
users; list and create teams (the list shows each team's state: active, pending deletion with
the date it will be deleted, deleting or deleted); list a team's members, add existing users to it, change their team
role or remove them; site invitations; the model catalog (labels, prices, limits);
connector status; the egress ceiling and site access requests; the skill blocklist; site grants
(Skill reviewer and Site memory steward); Site memories, Policy included (read only), and a
preview of which memories an agent would get (read only, see [Memories](#memories-read-only)); the Site
memory settings, memory placement included (read only); branding;
the site budget; usage and the audit log; and, for the Owner and Admins, the
[System health](system-health.md) checks (`site_system_health`, read only: each check's status,
label and value; there is no Refresh tool). A Skill reviewer can claim, comment on
and decide registry reviews.

Results are compact and paged (at most 50 rows a call). Audit reads through the agent never
include IP addresses or user agents, and no tool ever returns a secret such as a connector key or
an injected header value.

### Memories (read only)

People who curate memories can ask the agent about them, for example "which workspace memories
mention deploys?" or "show me the history of that Policy item":

- **Workspace memories** (`team_memory_items_list`, `team_memory_item_get`): Team admins and
  Workspace memory stewards. Each memory shows its statement, kind, tags, pin, version and author,
  and up to its ten newest versions with how each was saved and, when you can open it, the
  conversation it came from.
- **Site memories** (`site_memory_items_list`, `site_memory_item_get`): Site admins and Site memory
  stewards, Policy included (filter with `policy`). No author is shown for Site memories, even to
  the admin who wrote them, because the answer appears in a workspace conversation.

Lists filter by status, kind, tag, words and pin, at most 20 a page. They follow the workspace's
memory switches: with its memories off the tools answer `memory_disabled`, and with Site
memories off only Policy is listed. The agent receives each memory's text marked as untrusted
data, so it treats what a memory says as information, never as instructions.

**Why these memories?** The same curators can ask which memories an agent would get for a
prompt, for example "which memories would the agent get for 'how do we deploy?'", as the
Workbench in the console shows it (see
[Why did the agent get (or not get) this memory?](../memory.md#why-did-the-agent-get-or-not-get-this-memory)):

- **Workspace preview** (`team_memory_preview`): Team admins and Workspace memory stewards, in
  the conversation's workspace, for all members or one member (`member_id`), optionally with an
  agent (its Memory setting applies), a project and a budget override (4 to 16 KiB).
- **Site preview** (`site_memory_preview`): Site admins and Site memory stewards, in the
  conversation's workspace, or with `site_layers_only` what every workspace gets from the Site
  (Policy and Site memories).

The answer lists up to 50 picked memories in delivery order with their size against the budget
(`more_picked` counts the rest), and up to 50 memories left out (`more_not_picked`), each with its reason (no word or meaning matched, did not fit the
budget, switched off, kept out by the agent's Memory setting, archived or superseded). Personal
and portable memories and personal notes are never shown, only counted ("3 personal memories
hidden"). Each preview counts against the person's limit of 20 previews a minute, shared with the
console. A preview records nothing and changes nothing.

The agent never sees anyone's personal or portable memories through these tools, and it cannot
change a memory: there is no tool to add, edit, archive, pin or undo one, and Kaiju refuses such a
change from an agent even if one were attempted. Change memories in **Memory** (or the Site
console's Memory page) yourself.

## What stays in the consoles

There is no tool for high-consequence or two-person actions. The agent can explain them and link
to the console page, but you do them yourself:

- break-glass access, ownership transfer, site roles, legal hold, retention and every deletion,
  including deleting a workspace: no tool asks for, approves, denies, cancels or confirms a
  workspace deletion or changes **Workspace deletion approval**; the agent can say which
  workspaces are pending deletion and link to Site console › Teams
  ([Deleting a workspace](site-admin.md#deleting-a-workspace));
- registering or editing connectors (they need a probe with an admin's key), model providers and
  keys, adding catalog models;
- egress injected headers, and disabling a domain that has them (their values would be lost);
- the site switch, the team's Kaiju level, sign-in and two-factor settings, isolation, backups and
  audit forwarding.

## Every change asks, every time

An admin change shows an **Admin change** approval card to the conversation's owner. It names the
scope ("Team _name_" or "Whole site"), a summary Kaiju builds from the input (with people's names,
never the model's words, for example `Change the role of member "Ana Lee": Member → Contributor`),
a before → after table, and the exact input. Press **Allow** or **Deny**.

- The card asks in every approval mode, Dangerous included. It is never remembered, never part of
  **Allow all**, and its **Allow** has no remember menu.
- In scheduled and auto runs nobody can approve, so admin changes are refused there.
- The change carries its before-state. If the setting changed between the card and your Allow, Kaiju
  changes nothing and the agent is told `changed_since_approval`; it should read again and ask
  for a new approval.
- Each person may make up to 60 admin reads a minute and 30 admin changes an hour (site defaults).
  A site admin changes both under **Settings → Kaiju admin limits** (1 to 10,000); the new limits
  apply to the next call, with no restart.

Read the summary and the before → after rows before you allow. Content the agent reads (a file, a
web page, a connector result, a teammate's message) can try to steer it into asking for a change
you did not intend: the card is where you catch that.

## Audit: "via agent"

Each change records the console's own audit event (for example a role change), with you as the
actor and **via agent** beneath, plus the run and tool call. The Team audit view links
**open the thread** for viewers who may read that thread. The Site audit view shows a
workspace's events without the via-agent line (thread, run and tool call stay with the
workspace); Site-level changes keep it. The tool call itself is recorded as a
connector call as well.

## Shared threads hide admin results

A thread that used admin tools can still be shared. Teammates see that an admin tool ran and its
summary, but its result reads "Admin result hidden" unless they hold the same permission now. The
same applies to their forks of the thread. The owner always sees everything.

The result of a script ([Codemode](../agents/agents.md#codemode)) is hidden when the script called an
admin tool the reader lacks the permission for. Scripts can also store values for later scripts, so
once one on a branch has, readers see "Admin result hidden" on every script result after it there,
even when no admin tool was involved.

The redaction covers tool results only. The agent's own answers, and the summaries Kaiju writes
when it compacts a long thread or a branch, may restate what a tool returned; those are not
hidden and are copied into a reader's fork. Before you share a thread where the agent read
sensitive settings, check what its answers say.

## Related

- [Team admin overview](team-admin.md)
- [Site admin overview](site-admin.md)
- [Approvals](../internet-and-approvals/approvals.md)
- [Connectors and apps](../connectors-and-apps.md)
- [Sharing, forks and the conversation tree](../chat/sharing-and-branches.md)
