---
title: Smart Starters
summary: The suggestion chips under Suggested in this workspace in a new conversation, how they are made (requests at least three members asked about, reworded by the workspace's model, never anyone's own words; the projects, project files and connectors at least three members used, shown only if you can open them), what is sent to the model provider, how to keep your conversations out (My settings › Use my conversations for Smart Starters), and for admins where they are allowed (Site console › Settings › Allow Smart Starters) and turned on (Team console › Smart Starters), Refresh now and the nightly refresh, the preview, Hide and Show, pinned starters of your own, and where the cost appears.
section: Chat and threads
order: 5
audience: member
---

Smart Starters are suggestion chips in a new conversation, built from what your workspace does:
the kinds of things its members keep asking for, and the projects, files and connectors they use
most. They are off until a workspace admin turns them on, and you can keep your own conversations
out of them.

## What you see

Under the message box of a new conversation, after the agent's own conversation starters, up to
four chips appear under **Suggested in this workspace**:

- **Popular requests**: a general starter such as "Summarise last week's sales by region", written
  for a kind of request several members made recently.
- **Popular resources**: "Ask about _project_", "Review _file_", "Ask _connector_" or "Use _tool_
  from _connector_", for what the workspace uses most.
- **Pinned starters**: starters a workspace admin wrote, shown first.

Choosing a chip puts its text in the message box and moves the cursor there. Nothing is sent until
you press **Enter**, so you can finish or change the text first. The chips step aside once the box
holds text. See also [Suggestions in a new conversation](composer.md#suggestions-in-a-new-conversation).

## How your conversations are used

Smart Starters are built so that no chip can point back at one person:

- **Only shared topics.** A kind of request becomes a suggestion only once at least **three
  different members** asked about it in the last 30 days, however often one or two people asked.
  A project, file or connector becomes a chip only once at least three members used it.
- **Always reworded.** The suggestion is written fresh by a model as a general starter. It never
  repeats anyone's wording, and a suggestion that contains a name, an e-mail address, a number, a
  link, an identifier or a run of words from a conversation is thrown away.
- **Only the titles leave Kaiju.** To write the suggestions, a refresh sends a few **conversation
  titles, as they are** (at most 8 topics, 5 titles each, each cut to 120 characters) to the model
  provider behind the workspace's default model, the same provider the workspace's conversations
  already go to. Nothing else from a conversation is sent, and only suggestions that pass the
  check above are kept.
- **Only what you can open.** A resource chip appears only for a project, file or connector you
  can open yourself at that moment. Your personal files never become chips.
- **Only this workspace.** Nothing is shared with other workspaces.
- **Left out:** conversations in Trash, copies and forks, conversations a schedule started, agent
  tests and evaluations, and the conversations of members who opted out (below).

Kaiju stores only the suggestions and counts (how many members, how many conversations), never
who asked or used something.

## Keep your conversations out

Open **My settings** in the profile menu at the right end of the top bar (`/me/settings`) and
turn off **Use my conversations for Smart Starters**, then **Save**. The setting is for the
workspace you are in; each workspace has its own.

It takes effect at the **next refresh** (every night, or sooner if an admin refreshes): from then
on your conversations and the resources you use are not counted, and every suggestion is worked
out again without them. You still see the workspace's chips. Turn it on again any time.

## For workspace admins

### Who turns them on

- A **site admin** decides whether workspaces may use Smart Starters at all: **Site console ›
  Settings › Smart Starters › Allow Smart Starters** (allowed by default). When it is off, no
  workspace shows chips or refreshes them, and what is left is deleted by the nightly retention
  pass. See [Site admin overview](../admin/site-admin.md#system).
- A **workspace admin** (who can manage the workspace's models) turns them on for the workspace:
  **Team console › Smart Starters › Show Smart Starters in new conversations**, then **Save**. It is
  off by default. While the site does not allow Smart Starters the switch is disabled with a note
  saying so. Turning it off deletes the generated suggestions and resource counts at once; your
  pinned starters stay.

Before turning them on, tell your members: a refresh sends a few conversation titles to the
workspace's model provider (see [How your conversations are used](#how-your-conversations-are-used)),
and they can opt out.

### Refresh

Suggestions are worked out again **every night** for each workspace with Smart Starters on.
**Refresh now** on the Smart Starters page does it at once; at most one refresh runs every 5
minutes. While it works the button reads **Refreshing…**. Under **Refresh** the page shows when the
last refresh finished and how many suggestions and popular resources it wrote, or, when it wrote
nothing, why: Smart Starters were off, the budget was at 80 %, there is no default model, server
model calls are not set up on this site, or the model call failed. A failed refresh keeps the
previous suggestions. Opt-outs and threads moved to Trash drop out at the next refresh.

### Preview, hide and pin

The Smart Starters page lists everything members can be shown:

- **Your pinned starters**: starters in your own words, shown first in everyone's chips. Type the
  **Chip text** (up to 80 characters) and, if the message box should get something longer, the
  **Message box text** (up to 500), then **Pin starter**. A workspace keeps up to 4; **Delete**
  removes one after you confirm. They are never counted or reworded.
- **Suggestions**: the generated suggestions with how many members asked, each **Shown** or
  **Hidden** (a generated suggestion cannot be pinned; write your own starter to put something
  first). **Hide** keeps a suggestion out of everyone's chips, and it stays
  hidden while members keep asking about it; **Show** brings it back.
- **Popular resources**: the projects, project files and connectors with how many members used
  them, in how many conversations, and when last. This list is not filtered; each member's chips
  are.

Every change (turning on or off, a refresh that wrote new suggestions, hide, show, pin, delete)
is recorded in the workspace's audit log, without the starters' text.

### What it costs

Each refresh is one short model call on the workspace's default model, charged to the
**workspace budget**, never to a member's. It is skipped when a site or workspace budget is at
80 %, and capped in size. A workspace with no topic shared by three members makes no call at all.
On the **Usage** page the calls show as the **Smart Starters** kind; the by-member breakdown
currently lists them under the admin whose account carried the call (the one who pressed Refresh
now, or a workspace admin for the nightly refresh), although that admin's own budget is not
charged. Showing them as workspace spend there is planned.
