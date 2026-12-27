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
nothing, why: Smart Starters were off, another refresh was running, no active workspace admin
could carry the model call, the workspace has no default model, the workspace or site budget was
at 80 % or more, server model calls are not configured on this site, the model call failed, or
the model's reply could not be read. A failed refresh keeps the
previous suggestions. Opt-outs and threads moved to Trash drop out at the next refresh.

### Preview, hide and pin

The Smart Starters page lists everything members can be shown:

- **Your pinned starters**: starters in your own words, shown first in everyone's chips. The **+**
  beside the heading (**Pin a starter**) opens a panel: type the **Chip text** (up to 80
  characters) and, if the message box should get something longer, the **Message box text (optional)** (up
  to 500), then **Pin starter**. A workspace keeps up to 4 (at 4 the **+** is unavailable); the
  red **Delete** _starter_ icon removes one after you confirm. They are never counted or reworded.
- **Suggestions**: the generated suggestions with how many members asked, each **Shown** or
  **Hidden** (a generated suggestion cannot be pinned; write your own starter to put something
  first). The **Hide** _suggestion_ icon keeps a suggestion out of everyone's chips, and it stays
  hidden while members keep asking about it; the **Show** _suggestion_ icon brings it back.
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

## Suggestions for your attachments

When you add something to the message box of a **new, empty conversation** (a file from your
computer once it has uploaded, a workspace file with `@`, or a table or other item from a
connector's picker), the chips under the box change to up to four starters about what you
attached, under **Suggested for your attachments**, such as "Chart revenue by month from
`sales_2026`" or "Compare the totals in `q3.csv` and `q4.csv`". While they are shown, the agent's
conversation starters and the Smart Starter chips step aside; remove the last attachment and they
come back.

- **Two steps.** The first chips appear at once, built from names, file types and columns only
  (**Finding suggestions…** shows until they do). A moment later the workspace's default model
  rewrites them from a small sample and they take the same places (screen readers hear
  "Suggestions updated" once). If the model is unavailable, the first chips stay; if no
  suggestion can be made at all, the usual chips come back.
- **Several attachments.** At least one chip combines them when that makes sense (join two
  tables, compare two files); the rest are about one attachment each.
- **What you can do with them.** As with every starter, a chip puts its text in the message box
  and moves the cursor there; nothing is sent until you press **Enter**. They step aside while the
  box holds text and come back when you empty it. They only suggest what the conversation's agent
  can do with its tools and skills.
- **Only in a new conversation.** Once the first message is sent, the follow-up suggestions
  after each answer take over.

### What is sent and what it costs

Only what **you** attached is read, with your own access: your own uploads and workspace files,
and a connector's table through its picker with your own key or sign-in. For the model step Kaiju
sends the names, file types and sizes, columns and types, and a small sample (the first 20 rows
of a table, or the first 2 KB of a text file; images, PDFs and other binary files by name and type
only) of up to five attachments, plus the names of the agent's tools and skills, to the provider
of the workspace's default model, the same provider your conversations go to. The call is charged
to **your** budget (a few hundred tokens), at most 20 a minute. Kaiju keeps only the suggested
text for 24 hours, so adding the same attachments again costs nothing; it is never shown to
anyone else.

### Hide them

**Hide suggestions** next to **Suggested for your attachments** hides them in this workspace and
sends nothing more. To see them again, open **My settings** (`/me/settings`), turn on **Show
suggestions for my attachments** and click **Save suggestions for attachments**. Hiding them does
not hide the Smart Starter chips: once you hide the suggestions (or a site or workspace admin
turns them off), the agent's conversation starters and the Smart Starter chips show again even
while something is attached.

### For admins

- A **site admin** decides whether workspaces may offer them: **Site console › Settings ›
  Suggestions for attachments › Allow suggestions for attachments** (allowed by default), then
  **Save suggestions for attachments**.
- A **workspace admin** (who can manage the workspace's models) can turn them off for the
  workspace: **Team console › Smart Starters › Suggestions for attachments › Suggest starters for
  attachments in new conversations**, then **Save suggestions for attachments**. It is **on** by
  default; while the site does not allow them the switch is disabled with a note. Turning it off
  deletes the cached suggestions at once.

These switches are independent of Smart Starters: a workspace may have either one without the
other, and opting out of Smart Starters does not change them. Every change is recorded in the
audit log. On the **Usage** page the calls show under each member as the **Attachment suggestions** kind.
