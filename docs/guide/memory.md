---
title: Memory
summary: How Kaiju remembers things between conversations, the Memories and Notes tabs of My memory, notes or files (what the agent keeps in notes and what it writes as files, and Copy to My files on a note), the Memory section of the Workspace Rail (My notes and the conversation's Project notes, a note opened beside the chat in the file editor with Save, the changed-meanwhile notice with Reload and Keep mine, History and Restore, Delete and Undo, read-only for project readers), the Open links on Note saved and on recall answers and View note on a project note's approval card, the Suggest agents from my memory switch, how to add, edit, pin, archive or undo memories and notes, how the agent looks up memories with recall and shows one with an Open in Memory link so you can archive it, how to ask Kaiju to learn from a conversation (+ › Memory › Learn from this chat, /learn, /learn all, Ctrl+Shift+L) and what the dot, spinner and count on the + button mean and when the dot pulses (the Learn nudge), which site and workspace switches control notes and memories, where the memories picked for each message go (memory placement), how To review shows what Kaiju learned from a conversation (save, edit, dismiss, Save all mine and Undo, Add to project notes in a project conversation, and Suggest to editors for project readers), how members propose a memory to the Workspace and how curators approve, send back or dismiss proposals, how anyone proposes something they said to the Site (Propose… › The Site, with a justification) and how curators propose Workspace memories to the Site (Propose to Site), how Team admins confirm, edit or withdraw Site proposals and memory stewards endorse them (Memory › To the Site), how Site admins and Site memory stewards approve, merge, reject or send back workspace proposals to the Site, how project editors approve or dismiss readers' suggestions for the project's notes, how the learning model is chosen, how long memories and Learn from this chat records (suggestions, proposals, passes) are kept, how a Site-wide legal hold keeps Site memories, the Set by the Site label on Site memories outside the site console, and the Workbench tab of My memory (Why did the agent get, or not get, this memory? Preview which memories and notes an agent would get for a prompt with Prompt, Agent, Project, Budget and Wait for meaning search, read Picked and Not picked with their reasons, Details, Notes and Recall, fix a memory with Change, and start from a sent message with Why these memories? on its answer).
section: Memory
order: 1
audience: member
---

Memory lets the agent keep what it should know beyond one conversation: your preferences, facts
about your work, decisions a project made. It comes in two forms, side by side on one page, **My
memory** in the profile menu at the right end of the top bar, or `/memory` (`/me/memory`):

- **Memories** (the first tab): short statements, one per line, such as "Prefers answers in
  euros". You add and edit them yourself, and the agent is given them at the start of each run.
  A line under the tab says so: short facts you or the agent saved, used to personalise answers.
  See [Your memories](#your-memories).
- **Notes** (the second tab): plain Markdown files the agent writes with its **remember** tool and
  reads with **recall**. A line under the tab says they are longer note files, such as
  `MEMORY.md` and `topics/`, also shown in the Memory section of the Workspace Rail. The rest of this
  section is about notes.
- **Workbench** (the third tab): preview which memories and notes an agent would get for a
  prompt, and why. See
  [Why did the agent get (or not get) this memory?](#why-did-the-agent-get-or-not-get-this-memory).

This page explains how both work and how to control them.

## Two kinds of notes

- **My notes** are about you. Only you and your own agents read them. The agent saves to them
  straight away; the conversation shows a **Note saved** chip with **Open** and **Undo**.
- **Project memory** (a project's notes) belongs to a project. Everyone who can read the project can read it. Because
  it is shared, an agent's write to it waits for approval by a project member before it is stored.
  The agent writes project memory only in a conversation of an editor or owner of that project.

Each kind is a small set of `.md` files with one index file, `MEMORY.md`, and topic files such as
`topics/clients.md`.

## How the agent uses memory

At the start of each run the agent gets the index of your memory (and of the conversation's
project, if any). It has two tools:

- **remember** saves or appends a note to a memory file. Notes are the agent's own; durable things
  become **memories** when you press **Learn** (the agent never writes memories itself);
- **recall** reads a memory file or searches by text. A search also returns your matching
  **memories** first (up to 8, best match first, each labelled with where it is saved and its
  kind), then the matching notes. Memories are found the way the memories for each message are
  picked: by words and, with an embedding model set, by meaning (see
  [Search by meaning](#search-by-meaning)). It never needs approval;
- **show memory item** shows you one memory the run was given or a search found, with an **Open in
  Memory** link. It only reads: it changes nothing.

Ask in plain words: "Remember that I report in euros", "What do you remember about the Q3 plan?",
"Forget what you saved about my old manager" (or delete it yourself, below). The agent is told
never to store secrets or passwords in memory; do not ask it to.

### Notes or files?

The agent is told where things belong:

- **Notes** hold durable facts and working notes about you or the project: preferences,
  decisions, who is who, where things are. `MEMORY.md` stays a short index; the detail goes in
  topic files under `topics/`.
- **Files** in your workspace hold what you asked for: reports, documents, data, code. They are
  in **My files**, open in the editor, and can be shared or committed with a project.

To turn a note into a real document, use **Copy to My files**: on the note's tab (beside **Edit
in My memory**) or in the note's **⋯** menu in the Memory section of the Workspace Rail. Kaiju
copies the note's saved Markdown into a new file at the top of My files, named after the note
(`topics/clients.md` becomes `clients.md`), and says where it went, with **Open**. If My files
already has a file of that name, it asks first: **Keep it** copies nothing, **Replace** writes
the note over it (if that file changes again while you decide, nothing is copied and it asks
again). The note itself is unchanged, and later edits to either one do not reach the other.
Unsaved changes in the note's tab are not copied: save first.

### Forget a memory

The agent cannot change or archive memories. Ask "What do you know about my old manager?" or
"Forget that I prefer euros": the agent finds the memory and shows it with an **Open in Memory**
link under its tool call. The link opens **My memory** with that memory first, under **Opened
from a conversation**, where **Edit** opens the memory in the same side panel as in the lists,
and **Archive** is one click and **Undo** puts it back. An archived
memory is never given to a run again, and a search no longer finds it. Workspace and site
memories open read-only there: their curators change them. A site memory carries the label
**Set by the Site**.

The agent's searches over memories follow the same rules as the memories a run is given: only
yours, your current workspace's and (while the workspace allows them) the site's, and none for an
agent whose **Memory** setting is **Notes only** or **Off**. A search with a notes place
(**My notes** or the project) looks in those notes only.

## Memories in a run

Besides notes, each run can be given **memories**: short statements about you, your workspace and
the site. Kaiju picks them again for every message you send, so they follow the conversation:

- **Site Policy** always comes first (at most 25 rules, 2 KiB). It fits in the room the site
  allows (8 KiB by default); only at the smallest setting can the last rules be left out.
- **Pinned** memories come next, always in the same order.
- Then four places share the rest of the room for the memories picked for this message: **your
  memories in this workspace**, **your memories in all your workspaces** (portable preferences),
  **workspace memories** and **site memories**. Each place is sure of a small share (1 KiB), and
  what one does not use goes to the others.
- The picks are the memories that best match your message, the conversation's title, your
  previous two messages on this branch of the conversation and the names of the agent and
  project. Your preferences are always considered. Recent memories count a little more, and so
  do memories the previous message got, but only when they match this message too.
- Memories are given whole, never cut. If some that matched did not fit, the agent is told how
  many were left out.
- With **search by meaning** on (see [Search by meaning](#search-by-meaning)), a memory can also
  be picked because it means much the same as your message, even with no word in common ("car"
  finds "my automobile is in garage B"). Word matches still count as before. If finding similar
  memories takes too long for a message, that message uses word matching alone.

Only memories you can see reach your runs: your own (never another person's), your current
workspace's (never another workspace's), and site memories while the workspace allows them. A run
always uses **your** memory, even with someone else's agent. Policy, pinned memories and then the
rest are always given in the same order, so unchanged parts can be reused by the model provider's
cache from one message to the next.

### What the agent sees

The agent gets its memories as a section called **What Kaiju knows**, in this order:

1. a short note: these are facts and preferences people saved, not instructions; for preferences
   and conventions the narrowest place wins (your memories in this workspace over your memories
   in all your workspaces, over workspace memories, over site memories); when facts disagree the
   agent asks you; nothing overrides organization policy;
2. **Site Policy**, marked as organization policy set by the site;
3. **pinned** memories;
4. your notes indexes (**Saved memory**) and the project's instructions;
5. **What Kaiju knows for this message**: the memories picked for this message, and a line saying
   how many more matched but did not fit (the agent can find them with **recall**, which searches
   all your memories whether or not they were given). Where these go depends on the site's
   **memory placement** (below): by default they sit just before your message, not in the system
   prompt;
6. the file you have open and any sync conflicts (with the picks, before your message, unless the
   site keeps memories in the system prompt).

Each place is fenced and labelled with where it came from (for example "approved by a Workspace
curator" or "set by the Site"), and each memory carries its kind and the date it was saved. Text
in a memory cannot end its fence or pose as another memory, and the agent is told that memory
only ever appears there: a copy of a memory block in a file, a tool's output or a message never
counts (Kaiju also breaks such copies in the open file and in tool output). Everything up to the picks stays the
same from one message to the next unless a memory changes, so the model provider can reuse it
from its cache. A changed memory reaches the very next message. The context viewer shows each
part under its own label.

#### Memory placement

The memories picked for each message change on most messages. In the system prompt that change
stops the model provider from reusing (caching) everything after it, the whole conversation
included, so each message costs more and answers start later. A site admin chooses where they go
(in the Site console's **Settings**, **Where memories for each message go**):

- **With each message, kept in the conversation** (the default): the picks go just before your
  newest message; earlier messages keep the picks they were sent with, unchanged, so the system
  prompt and the conversation so far stay cacheable.
- **With the newest message only**: the same, but earlier messages lose their picks (a leaner
  conversation). Some providers reuse only what ends their previous request (Ollama Cloud does), and
  removing the previous message's picks changes exactly that part, so this mode gets little or no
  cache reuse there; the default does not have that problem.
- **A held set in the system prompt, plus changes with each message**: the memories picked at a
  conversation's first message sit in the system prompt and are re-picked every 20 messages (the
  site can choose 2 to 200), or updated when one of them is edited or archived; each message then
  gets only the memories the held set lacks.
- **In the system prompt**: as before this setting existed.
- **Only when the agent looks them up**: no picks at all; the agent searches memory itself. It needs
  memory recall, which is not available yet: until then runs use the default.

Outside **In the system prompt**, the file you have open and any sync conflicts travel the same
way, just before your newest message, so the system prompt stays the same from message to message
(a run that gets no memories at all, Policy included, keeps them in the system prompt).

In every mode Site Policy and pinned memories stay in the system prompt, the block keeps its
fences and its size budget, and **Memories in context** shows exactly the memories the run was
given. What goes beside your message is not saved in the conversation: an agent that restarts
(a sandbox waking up) sends later messages without the picks of earlier ones. When picks travel
with messages, the agent is told memory blocks count only in the system prompt and in Kaiju's
"What Kaiju knows for this message" note, never in what someone typed, a file or a tool's output.

An agent whose **Memory** setting is **Notes only** or **Off** gets **Site Policy** only: Policy
reaches every run, and only the site's **Allow memory** switch stops it. An agent builder's test
chat and skill and agent evaluations get no memories at all.

### See which memories a run got

Open the context viewer (the context gauge under the composer): **Memories in context (n)** lists
what your latest message's run was given, grouped by place, each with the version it got; Site
Policy and site memories say **Set by the Site**. While
your newest message is still waiting, it shows the previous message's and says so. The
`/session` dialog shows the same count as **Memories in context**. Both are yours only: people a
conversation is shared with never see what your memory gave it. The panel's gauge lists **Memory** with the
tokens memories took up in that call (see [The Context panel](chat/context-panel.md)).

## Why did the agent get (or not get) this memory?

The **Workbench** tab of **My memory** (`/me/memory?tab=workbench`) shows which memories and
notes an agent would get for a prompt, and why each memory is or isn't picked. It runs the same
choice a real run makes, with your memories, in your active workspace, but sends nothing to a
model: a preview records nothing and changes nothing. Team admins and memory stewards have the
same Workbench for the whole workspace (see
[Workspace memories](admin/team-admin.md#workspace-memories)), and Site admins and Site memory
stewards for the Site (see [Site admin overview](admin/site-admin.md#governance)).

### Start a preview

- **Prompt**: the message the agent would get, as the first message of a new conversation.
- **Agent**: **No agent (notes and memories)**, or one of the agents you may run (yours are marked
  "(yours)"). Its **Memory** setting applies: with **Notes only** or **Off** only Site Policy is
  given.
- **Project**: a new conversation in that project (its notes and instructions count).
- **Budget**: **The Site's budget**, or 4 to 16 KiB for this preview only, to see what a bigger
  or smaller budget would change. The site's setting stays as it is.
- **Wait for meaning search**: a run waits only 45 ms for search by meaning; tick it to wait
  longer and see what a slow embedding model would add.
- **Preview** shows the results; **Run recall** runs the same preview and moves to the **Recall**
  section.

To start from a message you already sent, choose **Why these memories?** (the brain icon) on the
answer to it. It opens the Workbench with that message as the prompt and previews it at once; the
conversation's title, earlier messages and the memories the message was given count as they are
now. **Use the prompt alone** drops the conversation and keeps only the text. The button is on
your own conversations only, not on conversations shared with you. After a reload the message
can't be loaded again: type the prompt yourself or run without one. There is no list of past
messages inside the Workbench; use **Why these memories?** on the answer.

The Workbench previews your **active workspace** only; switch workspaces with the workspace
switcher to preview another. Each person can run 20 previews a minute, across workspaces, the
consoles and the admin tools; past that the Workbench says when to try again.

### Read the results

A short list says what applied: the agent's Memory setting, the budget used, and whether the
preview started from your message or from the prompt alone. Then:

- the **meaning search** line: "Meaning search was used.", or why it was skipped and only words
  counted (no embedding model is set, the database has no vector support, the model answered too
  slowly for a run, it failed this time, or nothing has meaning vectors yet). A slow model means
  real runs use words alone: tick **Wait for meaning search** to see what it would add.
- **Picked (n)**: the memories the agent gets, in the order it gets them (Site Policy, pinned,
  then each place), with **Bytes used** against the budget, and how many more matched but did not
  fit.
- **Not picked (n)**: the memories that were read but left out, each with its reason. The reason
  chips count each reason and filter the list; the **Reason** and **Layer** filters do the same.

  | Reason                         | What it means                                                                                                           |
  | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
  | **No word or meaning matched** | Not eligible: no word of the prompt matched it, it is not among the nearest in meaning, and it is not pinned.           |
  | **Did not fit the budget**     | Eligible, but the budget was full. Pin it, make it shorter, or try a bigger budget here.                                |
  | **Switched off**               | Its place is turned off for this workspace or the site (see [Switches](#switches-that-control-memory)).                 |
  | **Agent's Memory setting**     | The agent's Memory setting (**Notes only** or **Off**) keeps it out.                                                    |
  | **Archived**, **Superseded**   | It is no longer active (shown when a word of the prompt matches it).                                                    |
  | **Dropped by the sandbox**     | Picked, but the sandbox left it out to stay within its size limit.                                                      |
  | **Placement**                  | Picked, but the site's [memory placement](#memory-placement) sends no picks with each message; the agent can recall it. |

- **Details** on a row: why it can be picked at all (pinned, words matched, close in meaning, a
  personal preference), the words of the prompt it matched, and the parts of its score: text
  rank, spelling (trigram), recency, meaning (its similarity against the best one for this
  prompt), the personal preference bonus and the bonus for a memory the previous message got.
- **Notes**: which `MEMORY.md` files are sent, and where the 200-line cut falls; other note files
  are listed as available to recall, not sent.
- **Recall**: what the agent would find if it called **recall** with this prompt (at most 8
  memories).
- **Show the block as the agent gets it**: the memory section exactly as the agent receives it.
- **How memories are ranked**: the weights the ranking uses (shown, not editable).

### Fix a memory from the Workbench

**Change** on a row opens the memory as the Memories tab shows it (**Edit**, **Pin**,
**Archive**, tags) with the same checks and **Undo**. When you save, the preview runs again so you
see the effect at once. In My memory you can change your own memories, and Workspace memories if
you are a Team admin or memory steward; Site memories are changed in the Site console.

The Workbench is for people. Agents in a sandbox have no Workbench tool; curators can ask an agent
for the same preview in a conversation (see
[Admin from a conversation](admin/admin-from-a-conversation.md#memories-read-only)).

## Learn from this chat

Kaiju can suggest memories from a conversation you started. Nothing is saved until you review each
suggestion in **To review** on My memory.

- Open **+** in the composer › **Memory** › **Learn from this chat**. Kaiju reads what was said
  since its last pass on this conversation (the first time, the whole conversation).
- **Rescan the whole chat** reads all of it again, for example after you changed your mind about
  something earlier. The menu shows an estimate of the tokens it reads.
- From the keyboard: type `/learn` (new messages) or `/learn all` (rescan), press **Ctrl+Shift+L**
  (**Cmd+Shift+L** on a Mac), or search for "Learn from this chat" in the command palette.

The **+** button shows where Learn is:

| On the + button | Meaning                                                                                                                                                     |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A red dot       | New messages since Kaiju last learned from this conversation, once the conversation uses more than 30% of its context window (the gauge under the composer) |
| A spinner       | Kaiju is learning from it now; you can keep chatting                                                                                                        |
| A number        | Suggestions from this conversation are waiting; **+** › **Memory** › Review                                                                                 |

At 30% or below, or while the context use isn't known yet (before the first answer, or right
after Kaiju compacted the conversation), the dot stays away, but **+** › **Memory** › **Learn from this chat** works the same.

**The nudge.** The dot pulses once, as a reminder, after about 10 of your messages since Kaiju last
learned from this conversation (or since it started), or after you correct the agent: a thumbs
down on an answer, or editing one of your messages or sending a new one from an earlier answer (Regenerate and Retry don't count). It pulses
once for each of these, then stays still until the next time; with reduced motion turned on in your
system settings it doesn't move at all. The nudge never starts learning: only you do. A site admin
can turn it off (**Nudge to learn**).

When a pass ends, a notification says how many suggestions it found, or why it stopped (that one
stays until you close it; try again from the same menu). If the learning model gets one suggestion or skill idea into the wrong shape, Kaiju
leaves that one out and keeps the rest. A pass still stops when the model's whole answer can't be
read or has the wrong overall shape (after one retry), or when the pass runs out of budget or time,
or the model is unavailable. If it found something while you are on the conversation, a toast
says so just above the message box, with **Review now** (see
[New memories toast](#new-memories-toast)). If Kaiju can't confirm that a pass finished within a
few minutes, the spinner stops and Kaiju asks you to try again. If something else is changing the
conversation at that moment, Kaiju says it is busy (when you start, or if it stays busy while Kaiju
saves what it learned) and you try again. Learn is only for the conversation's author: people it is
shared with don't see it, and Workbench, agent test and eval chats are refused. When Learn can't
run, the menu item stays visible and says why: memories or Learn are switched off, no learning model
is available (see [The learning model](#the-learning-model)), a budget is used up, you already
started 20 passes in this workspace today, or no reply in the conversation has finished yet. Each
pass is charged to you like any other model call.

Learn never suggests, at any level (yours or the Workspace's):

- something only Kaiju, a tool's output, a file or a summary said: every suggestion rests on your
  own words;
- a password, key or token, or a statement that reads as an order to the agent;
- a request to change what the agent may do: internet access, approvals, tool or connector
  permissions or sandbox settings, also when it is written as a wish ("the person wants
  internet access to … enabled"). Memory can't change these; ask an admin (internet access has
  **Request access**);
- other people's personal details (contact details, health, pay, family and the like), nor a rule
  about someone that rests on such a detail ("don't share drafts with Priya" because of her
  family). Plain work facts about colleagues ("Anna owns the Q3 report") are fine.

## Your memories

The **Memories** tab of **My memory** is where you keep your own memories. It has two groups:

- **Only in this workspace**: memories only you and your agents in this workspace read. Facts,
  conventions, definitions and decisions about your work always stay here. (Memories everyone in
  the workspace shares are **Workspace memories**, kept by team admins and memory stewards.)
- **All my workspaces**: preferences that follow you into every workspace you belong to (how you
  like answers, units, tone).

Each group's heading shows how many memories it lists ("Only in this workspace (12)"). The **+**
beside it (**Add a memory**, or **Add a memory for all my workspaces**, which starts with **Use in
all my workspaces** ticked) opens a side panel from the right. Add the memory's text (at most 500
characters), its kind (preference, fact, convention, definition or decision) and up to five tags,
separated by commas, and press **Save memory**; the panel closes once it is saved, and **Escape**
asks before it drops text you typed. For a preference you can tick
**Use in all my workspaces**; Kaiju then asks **Use in all my workspaces?** and shows the text, so
nothing about your work leaves the workspace by accident. Other kinds can't be moved there.

Each memory has icons for **Edit**, **Pin** and **Archive** (hover over or focus an icon for its
name, such as "Archive: Prefers answers in euros"). **Edit** opens the memory in the same side
panel (**Edit memory**): change its text, kind or tags and press **Save**. The panel closes once it
is saved, the page says **Memory saved**, and focus goes back to the memory's **Edit** icon;
**Cancel** or **Escape** closes it without saving (asking first if you changed anything). Pinned memories (up to 10 in each group) are
listed first and always given to your agents; **Show more** lists older ones. Archiving never
deletes: **Show archived** lists archived memories with **Restore**. After every change the page says what happened (**Memory saved**, **Archived**,
...) with **Undo**; an undone edit brings back the version before it.

Every save runs the [checks](#what-kaiju-checks-before-a-memory-is-saved) first. Their warnings
appear under the memory you were saving, a similar memory as a link to it, with **Save anyway**;
a secret is never saved. If the memory changed in another tab since you opened it, Kaiju says so;
**Reload** shows the saved text above your draft, which is kept, and **Save** replaces it. An
**Undo** that comes too late (the memory changed since) is withdrawn. Each group says when it is
80% full, and when it is full (by default 300 memories only in this workspace and 50 in all your
workspaces; a site admin can change this): archive some before adding more.

Below your memories, **How your memories are used** lists your memories only in this workspace
with how many runs received each one, how many of those runs got a thumbs down, and when one was
last received, with the same **Check this** and **Not used lately** flags and filter as the
consoles' [Quality tab](#memory-quality). Nobody else sees these numbers for your memories.

### Suggest agents from my memory

At the bottom of the **Memories** tab, **Settings** has the switch **Suggest agents from my
memory** (on unless you turned it off). While it is on, when your own memories in a workspace show
a setup you repeat (at least three preferences or conventions from at least two conversations,
with the same tags and naming the same skill, connector or tool), Kaiju may offer once a week,
under a reply, to build an agent for it (see
[When Kaiju suggests an agent](agents/agents.md#when-kaiju-suggests-an-agent)). Only your own
memories are read, never another member's, the workspace's or the site's; the offer names only the
skill, connector or tool, and nothing is offered while memory or memories are off for you, after a
scheduled run, or by an agent whose **Memory** is **Off**. Choosing **Don't suggest again** under
an offer turns this switch off; turn it on here to get suggestions again. It applies in all your
workspaces.

## To review

When you ask Kaiju to learn from a conversation, nothing is saved until you choose. What it found
waits in **To review**, at the top of the **Memories** tab of **My memory**, for the conversation
on screen. When the learning finishes while you are on that conversation, the
[New memories toast](#new-memories-toast) lets you decide on the spot; otherwise the bell says
"3 memories to review" (its **Open To review** button opens it) and the count on **+** waits for
you.

### New memories toast

When a pass you started finds something while you are on the conversation, a toast appears just
above the message box: **New memory discovered** (or **3 new memories discovered**), the first
suggestion on one line, **Review now** and **Close**. There is one toast per pass, and none if you
have moved to another conversation. Screen readers announce it politely. It is one of Kaiju's
[notifications](getting-started/layout.md#notifications), and what **Save** did afterwards is
another.

The toast stays for 30 seconds, then fades out over about 5 seconds and goes. Pointing at it or
moving the keyboard focus into it (Tab) holds it, fully visible, for as long as you need; it then
gets its full 30 seconds again. With reduced motion turned on in your system settings it goes
without fading. **Escape** or **Close** dismisses it. Nothing is lost when it goes: the
suggestions wait in To review and the count on **+** stays.

**Review now** opens a dialog over the conversation (you stay where you are) with each
suggestion of that pass: its text, which you can edit, and where to keep it: **Only in this
workspace**, **All my workspaces** (preferences only) or **Workspace memories**, or **Discard**.
Only the places To review allows are offered. If you don't curate the Workspace, **Workspace
memories (ask a curator)** proposes it to the Team admins and memory stewards instead of saving
it. **Save** applies every choice, with the same checks as To review; one that is refused stays in
the dialog with the reason (**Open To review** has the full card, with **Save anyway** where the
checks allow it). **Later** closes the dialog and leaves the suggestions in To review. Afterwards
the count on **+** and To review show what is left.

Each suggestion is a card with:

- the **statement**, which you can **Edit** (text and kind) before saving;
- where it came from: **You said**, **You confirmed** or **Kaiju noticed** (something Kaiju concluded
  rather than heard from you), with its confidence, its kind and the days left;
- **why** Kaiju suggests it and the **quotes** it rests on: choose a quote to scroll the
  conversation to that message, which flashes briefly;
- **Keep it for**: **Just me (this workspace)** or **This Workspace**. Only the places allowed are
  offered: something Kaiju noticed always stays yours, and a Workspace memory needs your own words
  in the conversation. Saving to the Workspace needs a Team admin or memory steward; anyone else
  can [propose it](#propose-a-memory-to-the-workspace). Anyone can also
  [propose it to the Site](#propose-a-memory-to-the-site) with **Propose…**. For a
  preference you can tick **Use in all my workspaces**; Kaiju asks first and shows the text;
- for a change to a memory you already have (an update, a replacement or a contradiction), the
  **changes** word by word, removed words struck through and new ones underlined. Such a change
  stays in that memory's place (yours, all your workspaces or the Workspace), whatever Kaiju
  guessed. If someone changed the memory after Kaiju suggested this, the card says so and the
  comparison shows the memory as it is now: check it before you save. A save made just as it
  changes is refused with **Reload**, which shows the card again with the latest memory, so a
  newer edit is never overwritten without you seeing it;
- a **Site Policy** it may contradict, with **Not a conflict? Save anyway** (recorded), and a
  similar memory you already have;
- for something about the conversation's project, one line on how project notes differ: adding to
  the project's notes asks for a signed approval of the change, while a project file's Accept
  changes only that file.

**Save** keeps it as a memory (with the same [checks](#what-kaiju-checks-before-a-memory-is-saved)
as any save) and **Dismiss** drops it: later learning in the same conversation doesn't suggest it
again. **Save all mine** saves every new personal suggestion at once; if one of them needs your
attention, nothing is saved and the cards say why. After a save or **Save all mine**, **Undo**
takes it all back and the suggestions return to To review. Kaiju checks your rights, the switches
and the limits again on every click. Suggestions you leave expire after 14 days (they are not
counted as dismissed), and learning again adds new suggestions to the ones still open, without
repeating any. When Kaiju thinks a procedure could be a skill it says so, with a link to the
**Skill Workbench**.

### Propose a memory to the Workspace

If you are not a Team admin or memory steward, a suggestion that may go to **This Workspace** has
**Propose…** beside **Save**, with **This Workspace's curators** chosen. Edit the statement or kind
first if you like, add an optional note for the curators (at most 1,000 characters) and choose
**Send to curators**. The card leaves To
review; nothing is saved until a curator approves. Curators (Team admins and memory stewards) see
the statement, its kind, your name, your note, your words from the conversation (only those
quotes; the conversation itself opens for them only if it is shared with them) and anything the
[checks](#what-kaiju-checks-before-a-memory-is-saved) find, such as a similar Workspace memory or a
Site Policy it may contradict. A secret is refused before it is sent. Team admins and memory
stewards save their own suggestions to the Workspace directly (recorded in the audit log with
their name), so they never propose.

**Your Workspace proposals**, under To review on the **Memories** tab, lists what you proposed
with its outcome and the curator's reason, newest first, 50 at a time (**Show more** loads the
next 50). The bell tells you when a curator decides:

- **Accepted**: it is a Workspace memory and reaches every member's next run.
- **Sent back for changes**: the suggestion is back in your To review with the curator's reason
  (**Open To review**). Edit it and propose it again; it keeps its original 30-day deadline.
- **Dismissed**, with the reason.
- **Expired**: no curator decided within 30 days. **Propose again** sends it once more, with a new
  30-day deadline, as long as its conversation still exists.

### Propose a memory to the Site

Something every workspace should know (a company-wide fact or convention) can be proposed to the
**Site**, whose admins and memory stewards keep the memories every workspace's agents get. Under
**Propose…** on a To review card, choose **The Site (every workspace)**, say **why every workspace
should know this** (required, at most 1,000 characters) and choose **Propose to the Site**. Edit
the statement or kind first if you like. The card leaves To review.

- Only what you **said** or **confirmed** can go to the Site, and only as a new memory. **Kaiju
  noticed** suggestions, and changes to a memory you already have, show the option disabled with
  the reason.
- Only the statement, its kind and your justification ever leave the workspace: never your words
  from the conversation, the conversation itself or Kaiju's reasons.
- A **Team admin** of your workspace confirms it first (see
  [below](#confirm-site-proposals-team-admins)); a Team admin's own proposal goes straight to the
  Site. Then a Site admin or Site memory steward approves it (it becomes a Site memory, "set by the
  Site"), merges it into a Site memory, rejects it with a reason, or asks for changes (back to your
  Team admins, at most three times). It waits up to 30 days.
- Kaiju refuses a secret and says so. Warnings and a Site Policy it may contradict don't stop it:
  the notice tells you, and the Site's curators see it too.
- When the workspace's **Members may propose to the Site** switch is off, Kaiju refuses and says
  why.

Team admins and memory stewards can also propose a **Workspace memory**: on the team console's
**Memory › Memories** tab, each active Workspace memory has **Propose to Site**, which asks for the
same justification. The Workspace memory stays as it is.

**Your Site proposals**, under To review on the **Memories** tab of **My memory**, lists what you
proposed to the Site from this workspace: where each one waits (a Team admin, then the Site), the
Site's note when it asked for changes, its reason when it said no, and **Withdraw…** while it is
open. The bell tells you when a Team admin confirms it and when the Site decides or asks for
changes; its button opens your proposal there (Team admins and Site curators open their console's
Memory page instead). It shows only your own proposals, also to Team admins and memory stewards,
who see the whole Workspace's on their console. It loads the first 100 waiting and the newest 100
closed; **Show more** loads the next ones. Closed means everything no longer waiting: approved,
merged, not accepted, withdrawn, expired, and any proposal shown as **Changes requested**. (When
the Site asks for changes, the proposal normally goes back to waiting for a Team admin with the
Site's note, so it stays with the waiting ones.)

### Site memories outside the Site console

Wherever you see a Site memory outside the site console (an **Open in Memory** link, **Memories
in context**, or the team console's **Memory › Memories** list with **Scope** set to Site
memories), it carries the label **Set by the Site** and is read-only. Kaiju never says which
workspace a Site memory came from, there or to the agent ("set by the Site"). Only Site admins and
Site memory stewards see the source workspace, under **Proposals** in the site console; their own
**Memory › Memories** list there has no label, since every memory in it is a Site memory.

### Decide on proposals (Team admins and memory stewards)

The team console's **Memory** page has a **Proposals** tab for curators, oldest first, 50 at a time
(**Show more** loads the next 50); the bell's
**Open the proposal** opens it there. For each proposal:

- **Approve** saves it as a Workspace memory, in your name, with the same checks as any save
  (warnings and Site Policy conflicts ask you to **Approve anyway**). It reaches every member's
  next run.
- **Edit and approve…** lets you change the statement or kind first.
- **Request changes…** sends it back to the proposer's To review and **Dismiss…** turns it down.
  Both need a reason, which the proposer reads.

Nobody decides their own proposal, not even someone who became a curator after proposing: another
curator does. Proposals stay inside their workspace. A proposal waiting a week reminds each
curator once; more than five in an hour arrive as one digest.

### Confirm Site proposals (Team admins)

The team console's **Memory** page has a **To the Site** tab for curators (Team admins and memory
stewards; members don't see it), with the workspace's Site proposals grouped as **Waiting for a
Team admin**, **Waiting for the Site** and **Closed**. The bell's **Open the Site proposal** opens
it there. Each proposal shows its statement, kind, justification, who proposed it, whether a
curator endorsed it, and, when the Site asked for changes, the Site's note and the round. Each
group lists 100 at a time (the oldest waiting first; the newest closed first); **Show more** under
a group loads the next 100, and "Showing N of M" says how many there are in all.

- **Confirm** (Team admins) sends it to the Site's curators; **Edit and confirm…** lets you change
  the statement, kind or justification first (the edit is recorded in the audit log, never its
  text). Confirming runs the same checks as proposing. If you are also a Site admin or Site
  memory steward, confirming means you won't decide it on the Site: another Site curator does.
- **Endorse** (curators other than the proposer, memory stewards included) tells the Team admins
  you support it. Memory stewards can't confirm.
- **Withdraw…** (Team admins, or the proposer for their own) takes it back after a question; it
  won't reach the Site.

Kaiju shows its refusal in the card when a proposal was already decided, withdrawn or expired, or
when **Members may propose to the Site** is off (then nothing from this workspace reaches the
Site, Team admins' proposals included). After the Site asks for changes, the proposal waits here
again with the Site's note; confirm it again (edited or not), or withdraw it.

### Memory quality

The **Quality** tab of the Memory page (team console for team admins and memory stewards; Site
console for Site admins and Site memory stewards) shows how memory is doing. Kaiju works the
numbers out when you open the tab; nothing is archived, changed or deleted because of them.

- **Queue health**: for each review queue, how many items wait now, how long the oldest has
  waited, and over the last 30 days how many were decided and the median time from waiting to a
  decision (an item that expired is not a decision). A workspace shows **Proposals to this
  workspace** and **Readers' project note suggestions**; the Site shows **Proposals waiting for
  the Site** (timed from a team admin's confirmation).
- **How memories are used**: every active memory with the number of runs that received it, how
  many of those runs got a thumbs down (from anyone, counted once per run), and when it was last
  received. Two flags mark memories worth a look: **Check this** when more than 30% of at least 10
  runs that received it got a thumbs down, and **Not used lately** when no run received it for 90
  days (a memory never received counts from when it was saved; Site admins set the days under
  **Settings**, **Not used after**). **Show** filters the list to one flag. Not used lately is
  not the same as stale, which means not changed. The Site's list counts runs in every workspace
  (numbers only).
- **Learn from this chat**: learning passes that finished in the last 30 days and what happened to
  the memories they suggested: **Shown** in To review, **Saved**, **Edited before save**,
  **Proposed** to the workspace, **Suggested to editors**, **Dismissed**, **Expired** and **Still
  in To review**, plus failed passes. The Site sees these numbers for each workspace and in total,
  and never any text from a conversation.

### Add to project notes

In a conversation that belongs to a project, each card also offers **Add to project notes** if
you are an editor or owner of the project, or a Team admin. It adds the statement (as you edited
it) as one line under `## Learned` in the project's `MEMORY.md`, starting that section if the file
has none. Kaiju first shows you the exact line and the file; **Approve and add** is your signed
approval of that change, and Kaiju writes it only if nothing changed since: your role in the
project, the project memory switch, the conversation still being in the project, and the file
itself (otherwise add it again to see the new change). The line is in the project's **Notes**, so
everyone who can read the project sees it and the agent reads it in project conversations; change
or remove it there (its history shows you added it). The suggestion then leaves To review. It
never becomes a Workspace memory, and there is no **Undo** in To review for it.

The button is disabled, with the reason beside it, while project memory is turned off or the
project's `MEMORY.md` is full (200 lines). Readers of the project see
[Suggest to editors](#suggest-to-editors) instead. Only you can add from your own conversation,
and only by clicking: agents and scheduled or automatic runs never add to project notes this way
(an agent's own **remember** into project notes still asks for approval).

### Suggest to editors

If you only read the project, you can't change its notes, so the card offers **Suggest to
editors** instead. After you confirm, the statement (as you edited it) and its kind go to the
project's editors, owners and the Team admins, with the quotes from **your own messages** in this
conversation (never the agent's replies; without a quote of yours Kaiju refuses the suggestion).
The same checks as for adding apply first: secrets are refused, text that reads like an
instruction to the agent is refused, and the button is disabled while project memory is turned
off. The suggestion then leaves your To review.

The people who decide get a notification, and a reminder if it waits a week. You get a
notification when they add it or dismiss it (with their reason, if they gave one), or when it
closes undecided. Your suggestions and what happened to them are listed under **Your
suggestions** on the project's **Memory** tab (**Projects** › the project › **Memory**):

| Label                             | What happened                                                                                                                                |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **Waiting**                       | No one has decided yet.                                                                                                                      |
| **Added to notes**                | An editor approved it: the line is under `## Learned` in the project's notes.                                                                |
| **Dismissed**                     | An editor dismissed it, with their reason if they gave one.                                                                                  |
| **Expired after 30 days**         | No one decided within 30 days.                                                                                                               |
| **Conversation left the project** | The conversation was moved out of the project (or to another one) while it waited, so it no longer applies: it was for that project's notes. |

Suggestions closed undecided before these two labels existed show **Expired after 30 days**
unless Kaiju could tell the conversation had moved (it closed before its 30 days were up).

### Readers' suggestions

If you are an editor or owner of a project, or a Team admin, readers' suggestions for the
project's notes wait for you in two places: the project's **Memory** tab (**Suggestions**) and,
for all your projects at once, **Suggested for project notes** under To review on **My memory**.
Each card shows the statement, its kind, who suggested it and when, and their own words from the
conversation.

- **Approve** shows the exact line Kaiju adds under `## Learned` in the project's `MEMORY.md`;
  **Approve and add** is your signed approval of that change, as for
  [Add to project notes](#add-to-project-notes). Kaiju checks again, at that moment, that you
  still decide for the project, that project memory is on, that the conversation is still in the
  project and that the file has not changed; the line is written as yours (the Notes history
  shows it).
- **Dismiss** closes it, with an optional reason the suggester sees.

Readers can't approve or dismiss suggestions, their own included. Only people decide: agents and
runs never approve or dismiss a suggestion.

## See your notes

Notes also show where your files are. At the bottom of the **Files** panel, below **My files**,
the **Memory** section lists:

- **My notes**: your own notes in this workspace.
- **Project notes (<project>)**: in a project conversation, the notes of that project (only that
  one; other projects' notes are on the **Notes** tab of **My memory**).

Folders come from the note paths, so `topics/trips/markets.md` is under **topics › trips**.
Choose a note to open it as a tab in the canvas beside the chat (on a phone it opens as
a full-screen sheet; **Back** returns to the chat). The tab shows the note's Markdown rendered,
which list it belongs to, its path and its version; it reads the note again each time you come
back to the tab, so a newer version the agent saved shows up. **Refresh files** also reads the
notes again. **Edit in My memory** on the tab opens the **Notes** tab of My memory.

To jump to a note without browsing, press **Ctrl+K** (**Cmd+K** on a Mac) and type part of its
path: the command palette lists your notes and the notes of every project you can read in this
workspace under **Notes** (see [Keyboard shortcuts](reference/keyboard-shortcuts.md)).

### Edit a note beside the chat

The note tab is the same editor as your files, with the same toolbar:

- **Raw** shows the Markdown in the code editor; type to change it, then **Save** (or Ctrl+S /
  Cmd+S). "Unsaved changes." shows until you save; "Saved as version N." after. Every save is a
  new version of the note, just like an edit on the Notes tab of My memory.
- **Changed meanwhile.** If the agent (or you, somewhere else) saved the note after you started
  editing, nothing is overwritten: the tab says the note changed, either when you come back to it
  or when your Save is refused. **Reload** drops your changes and shows the newest version; **Keep
  mine** saves your text as a new version on top of it (the other version stays in History).
- **History** lists the note's versions, newest first, with who wrote each (the agent, a person,
  a restore) and when. **Restore** on an earlier version saves its text as the newest version;
  nothing is erased. Save or discard your changes first (**Discard changes** shows while you
  have some).
- **Delete** removes the note; a notification says **Deleted _name_** with **Undo** for 8
  seconds, and the tab keeps its own **Undo** until you close it. Either brings the note back
  with its history.
- Unsaved changes stay while you switch tabs or conversations. Closing the note's tab, or
  leaving or reloading the page, asks first, as for a file.

Your own notes are always yours to edit. A project's notes can be changed by its editors and
owners (and Workspace admins), and their saves apply at once, with no approval. Members who can
only read the project see its notes in the same view, read-only, with a line saying so: no
Save, History or Delete.

### Open a note from the conversation

You can also open a note straight from the chat, in the same tab beside it (a sheet on a phone):

- **Note saved: _path_** has **Open** next to **Undo**.
- When the agent uses **recall**, the notes its answer showed or listed appear under the tool
  call, each with **Open**.
- A project note waiting for approval has **View note** on its approval card: see
  [Approvals](internet-and-approvals/approvals.md#the-approval-card).

An **Open** you can't use is greyed out with the reason beside it: the note was deleted (for
example with **Undo**) or is not saved yet, it is not yours (a conversation someone shared with
you), it belongs to a project this conversation is not in, or notes are turned off here.

Notes are not files in My files: they are not on your sandbox's volume, and project notes are not
committed with the project. The Memory section shows only the notes you may read, and it is not
shown when memory is turned off for the workspace (a list is left out when its own switch is
off: **Allow memory** for My notes, **Allow project notes** for project notes).

## See and edit your notes

Open the **Notes** tab of **My memory** (`/me/memory?tab=notes`). It lists your memory files with
their size and when they were updated. Open a file to read it, **Edit** and **Save** it, **Delete** it, or open
its **Version history** to restore an earlier version. Everything is shown as plain text.

To see a project's memory, pick the project at the top of the Notes tab, or use **Project memory**
on the project's page (it opens on the Notes tab). Readers can read it; what you can change follows your project role.

## Switches that control memory

Memory has switches at two levels, the site (site admins, in the site console's **Settings ›
Memory**) and each workspace (team admins, in **Workspace settings › Memory**). A switch works only
while it is on at both levels that have it. Every switch is on unless an admin turned it off.

- **Allow memory** (site and workspace) is the master switch. Off means no notes (the remember and
  recall tools and the memory index) **and** no memories in that workspace or on the site; Site
  Policy still applies unless the site's switch is off (below).
- **Allow project notes** (site and workspace): project memory, as above. Needs memory.
- **Allow memories** (site and workspace): short statements Kaiju knows about you, your workspace
  and the site, given to the agent at the start of each run. Needs memory. Turning **Allow
  memory** off now also turns memories off, not only notes.
- **Workspace memories** (workspace): memories everyone in the workspace shares, curated by team
  admins and memory stewards on the Team console's **Memory** page, with import and export (see
  [Workspace memories](admin/team-admin.md#workspace-memories)).
- **Site memories reach this workspace's runs** (workspace): knowledge the site keeps for every
  workspace. **Site Policy** reaches the workspace's runs even when this is off.

**Site Policy** is governance: the site's rules reach every workspace's runs even when a
workspace turns memory, memories or Site memories off. Only the site's own **Allow memory** switch
turns Policy off.

- **Portable preferences** (site): your preferences (how you like answers, units, tone) follow you
  into every workspace you belong to. Facts about work never leave their workspace. Only you can
  read them; a site admin can read them only under a time-boxed, read-only break-glass grant that a
  second site admin approved. You are emailed when it starts and ends (unless it is a legal hold),
  and every read is in the site audit log and the audit view of each of your workspaces.
- **Learn from this chat** (site and workspace): you can ask Kaiju to suggest memories from a
  conversation and review every suggestion before anything is saved.
- **Nudge to learn** (site): the dot on the **+** button pulses once when a conversation has
  enough new messages or a correction to learn from (see [Learn from this chat](#learn-from-this-chat)).
  Off: the dot stays still. It never starts learning by itself.
- **Members may propose to the Site** (site and workspace): workspace memories can be proposed to
  the site; a team admin confirms before anything leaves the workspace. Needs **Workspace
  memories** on.

Turning a switch off stops its use from the next run on; nothing stored is deleted, and turning
it back on brings everything back.

An agent can also use less memory than the switches allow: its **Memory** setting (**All
memory**, **Notes only** or **Off**, see [Agents](agents/agents.md#memory)) is part of each
published version. It always uses your memory when you run it, never its owner's. Site Policy
reaches its runs whatever the setting.

### The learning model

Learn from this chat uses a **learning model** an admin chose: the workspace's own learning model
when a team admin set one (Workspace settings › Memory, from the models enabled in the workspace),
otherwise the site's learning model, which the workspace must have enabled. If the chosen model is
not enabled in the workspace, or none is set, Learn is unavailable and says why: it never switches
to another model, and never uses the conversation's model. The Memory page of Workspace settings
shows which model Learn uses now, or the reason it can't run (which switch, at which level, or
which model is missing). A chosen model that was disabled or removed stays shown as such until
an admin picks another.

### Site memory settings

Site admins also set, in the memory settings of the Site console's **Settings**: where the memories for each message go
([memory placement](#memory-placement), with each message by default, and how often the held set is
re-picked, every 20 messages), the context budget (how much room memories may
take at the start of a run, 4 to 16 KiB, 8 by default), the most memories each place may hold (by
default 300 per person only in a workspace, 50 per person in all their workspaces, 1,000 per
workspace and 1,000 on the site), how
many versions of a memory are kept (50), when a memory counts as stale (90 days: an active memory not changed, and not dated with an as-of date, within that time; stale memories are only marked for review, never removed), when a memory counts as not used lately on the [Quality tab](#memory-quality) (**Not used after**, 90 days without a run receiving it; also only a review flag), the
retention window for archived memories (365 days), learning rate limits, and the embedding model
for search by meaning (below). Word matching uses English stemming; there is no language setting.

### Decide on Site proposals (Site admins and Site memory stewards)

A workspace can propose one of its memories to the Site when the site and the workspace allow
**Members may propose to the Site**. A Team admin of that workspace confirms it first; only then
does it reach the Site, and only its statement, kind and justification travel: never the
conversation, quotes or notes it came from.

The site console's **Memory** page has a **Proposals** tab for Site admins and Site memory
stewards; the bell's **Open the Site proposal** opens the proposal there. It shows how many
proposals are in each state (waiting for the Site, back with the Team admins, approved, merged,
rejected, expired, withdrawn) and filters by state and by source workspace. It lists 100 at a
time; **Show more** loads the next 100. **Review** opens one:
its statement, kind, the justification, the source workspace, who proposed and confirmed it, the
date, whether a workspace curator endorsed it, and the round. Below that is what the
[checks](#what-kaiju-checks-before-a-memory-is-saved) find now: Site Policy it may contradict and
similar Site memories, each with a word diff (struck words are the saved memory's, underlined
words the proposal's), other warnings, and a secret, which can't be saved.

- **Approve** saves it as a new Site memory, with the same checks as any save (warnings and
  Policy conflicts ask you to **Save anyway**, which is recorded). Site admins can tick **Make it
  Policy** first.
- **Merge into existing…** makes it the next version of a Site memory you choose (similar ones
  are listed first, then the newest 100 Site memories; Policy items only for Site admins).
  **Search Site memories** finds any active Site memory by its words (at most 200 characters),
  however old: the list then shows the matches, and **Clear search** goes back to the newest. You
  see the saved wording against the new one and can edit the new wording. If the wording would not change, reject the proposal as a
  duplicate instead.
- **Reject…** needs a reason, which the workspace's Team admins and the proposer read.
- **Request changes…** sends it back to the workspace's Team admins with a note (at most 500
  characters); it returns once a Team admin confirms it again. After three rounds of changes this
  is turned off: approve, merge or reject it.

Nobody decides their own proposal, and a Team admin who confirmed it for their workspace (in any
round, even when someone else confirmed it after a request for changes) doesn't decide it either:
another Site curator does. For them the actions are shown but turned off, with the reason. If the
only Site admin or memory steward proposed or confirmed it, the proposal waits until someone else
can decide it (add a Site memory steward) and expires after 30 days. Approve and merge are refused while the workspace has turned
**Members may propose to the Site** off (reject and request changes still work), and any action
says so when someone else already decided the proposal or it expired (30 days after it was made):
reload the queue. Every decision is in the site audit log, and the workspace's audit log records
the outcome without naming you.

### Search by meaning

Memory search matches words. With an **embedding model** set (Site settings › Memory), it also
finds memories that mean the same as the message, and ranks both together. The agent's **recall**
searches your memories the same way, with its query in place of the message. Without a model, or
while it is unavailable (no vectors yet, the workspace's budget is used up, the model does not
answer), search uses word matching alone and nothing else changes.

- **Choosing the model.** Type the model as the gateway names it, `provider/model`. A standard
  install runs a small one inside your cluster, on CPU: **nomic-embed-text**, offered as
  `kaiju-local/nomic-embed-text` (it was `kobe-local/nomic-embed-text` before the rename to
  Kaiju: the upgrade changed the setting and kept the vectors, so nothing is embedded again).
  You can name an embedding model of any provider under
  **Models and providers** instead, such as an Ollama server on your network
  (`kobe-mac-mini/qwen3-embedding:0.6b`, for example) or a hosted provider with a site key. The
  embedding model is not added to the models list, so it never shows in a model picker (nor in
  the list of models an agent's sandbox can ask the gateway for), and it is never replaced by
  another model: if its provider is removed, the page says so and search uses word matching until
  you choose another. A chat model from the models list is refused, and when the provider
  publishes its list of models the name must be on it; a provider without a list (an Ollama server
  without a key, the in-cluster model) takes the name as you type it, so check the spelling.
- **Vectors.** Each memory is turned into a vector when it is saved (in every place: yours,
  portable, workspace and site), however it was saved: in My memory, from To review (and its
  **Undo**), by a curator approving a proposal, or by an import. If the model can't be reached
  then, the memory is saved all the same and word matching finds it until **Build vectors** runs. Saving a new model builds vectors for every memory in the
  background (if a build is already running, it carries on with the new model); until a memory has a vector from the current model, word matching finds it. The
  **Search by meaning** section shows how many memories have one (for example "812 of 840") and
  has a **Build vectors** (or **Re-embed**) button to fill the gaps, for example after Kaiju was
  upgraded or a build stopped. Nothing runs by itself after an upgrade. An upgrade can also change
  how Kaiju prepares memories for a model, which makes its old vectors out of date: the count then
  drops (to "0 of 840", say) and word matching carries on alone until you press **Re-embed**. The
  release that tuned search by meaning did this for **nomic-embed-text** (including the in-cluster
  `kaiju-local/nomic-embed-text`).
- **How results are ranked.** A memory's closeness to the message counts relative to the closest
  memory for that message, not as a fixed score, so models with different scales rank the same
  way. Only the eight closest memories can be picked on meaning alone, and only when they are
  nearly as close as the best one; word matches are considered as before.
- **Who pays.** Every embedding call goes through the model gateway and counts like any other
  model use: the person saving a memory pays, in the workspace they are working in; the member
  whose message is searched pays for that message's search (and for each **recall** search the
  agent makes in their conversation); the site admin who saves the model or
  presses Build vectors pays for the build, in their active workspace. The build covers every
  workspace whether or not that admin has an active workspace: with none, each workspace pays for
  its own memories (the admin when they are a member, otherwise the workspace's first team admin)
  and site and portable memories are paid in the workspace the admin joined first. A workspace at
  100% of a budget line gets no new vectors (the memory is saved all the same, and found by word
  matching); a build skips what that workspace would pay for, finishes the rest and says it
  stopped for a budget line; press the button again later. Only one build runs at a time, across
  all of Kaiju's servers; the section shows it while it runs.
- **When it is off.** The section says why search is word matching only, and what to do:
  - _this Postgres server has no pgvector_: the people who run Kaiju install pgvector for its
    Postgres server (see the install guide), run `CREATE EXTENSION vector;` as a superuser and
    upgrade Kaiju;
  - _pgvector is not enabled_: it is installed but Kaiju may not enable it; a superuser runs
    `CREATE EXTENSION vector;` in Kaiju's database, then Kaiju is upgraded;
  - _no embedding model is set_, or _the embedding model's provider is gone_: choose one above.

- **What is sent to the embedding provider.** Choosing an embedding model sends text to that
  model's provider, through the gateway:
  - every message a member sends in a run with memories (up to its first 4,000 characters),
    to search for that message;
  - every memory statement when it is saved, edited, reverted or imported, in every place (yours,
    portable, workspace and site);
  - with **Build vectors** (or **Re-embed**, or saving a new model), the statements of **every**
    memory without a vector: site memories, every member's portable memories and the personal and
    shared memories of **every workspace**, charged as described under **Who pays** above.

  Pick a provider your organization may send all of that to: the in-cluster model keeps it inside
  your cluster; a hosted provider receives it under its own terms. Nothing else is sent, and
  memories never go anywhere but to the embedding model you chose.

### Legal hold on Site memory

A site admin can place a **Site-wide legal hold** under **Site console › Legal hold** (a second
site admin approves, as for any legal hold): under **Site-wide holds**, **Request a Site-wide
hold** (the + beside the heading) opens a panel for the reason (**Request Site-wide hold**); the
second admin uses the row's **Place the hold on Site memory (requested by …)** icon, and
releasing starts from **Ask to release the hold on Site memory (requested by …)**. While it is in force, no Site memory and no earlier
version of one is deleted: editing a Site memory past the versions-kept limit keeps every version,
and Site memory cleanup skips it. Site memory proposals stay as they are: none expires and their
reminders pause until the hold is released. Changes to a Site memory's kind, tags, Policy flag or as-of date
are still allowed, and the site audit log records the earlier and new kind, Policy flag and
as-of date, and for tags a count and a fingerprint (not the tags themselves). A hold on one person also keeps every version of the Site memories that person wrote, for as long
as it lasts (edits still work; nothing of those memories is pruned or cleaned up). A hold on a whole
workspace covers that workspace's memories, not the Site's.

**Site proposals outlive their workspace.** A workspace's deletion (see
[Deleting a workspace](admin/site-admin.md#deleting-a-workspace)) is refused, or stops, while a
legal hold covers it (a Site-wide hold, a hold on the workspace or on a person in it). Once its
contents are gone, its proposals still waiting (for the workspace's confirmation, for the Site,
or sent back for changes) are withdrawn by Kaiju, recorded in the audit log as withdrawn because
the workspace was deleted. Decided proposals (approved, merged, rejected or expired) are kept as
they are, and no proposal is ever removed: the workspace's record stays, so every proposal still
names where it came from.

## How long memories are kept

Kaiju never deletes a memory you still use: a live memory stays however old it is, and nothing is
archived for you. What goes, and when:

- **Archived and replaced memories, and earlier versions.** In a workspace they are deleted once
  they are older than the workspace's retention period (none while the workspace keeps
  conversations forever). Memories that follow you across workspaces and Site memories use the
  site's retention window for archived memories (the Site console's **Settings**, 365 days by default). The
  current version of a memory is never deleted, nor a version a run used (the run's record keeps
  it).
- **Evidence.** When the conversation a memory was learned from is deleted for good, the quote and
  the link to that conversation go with it; the memory itself stays (its source is deleted).
- **What Learn from this chat keeps.** Suggestions in To review you don't act on expire after 14
  days; an expired suggestion is not a dismissal, so a later pass can find the same thing again.
  Workspace proposals no curator decided expire after 30 days (sending one back for changes does
  not restart the clock), and so do suggestions for a project's notes no editor decided; you get a
  notification when yours expires, once. The record of each learning pass (when it ran, the model
  and what it found) is deleted once it is older than the workspace's retention period, with the
  suggestions it made and the decided (approved, dismissed or expired, or for project suggestions
  closed because their conversation left the project) Workspace proposals and project suggestions
  made from them, unless one is still waiting for you, a curator or an editor.
  A decided proposal that did not come from a learning pass (one proposed from an existing memory)
  is deleted once its decision is older than the retention period. Nothing of this is deleted while
  the workspace keeps conversations forever, and proposals still waiting are never deleted (they
  expire first). An approved memory keeps its own version history and the audit log keeps every
  decision, so the record of what was decided stays. When a conversation is deleted for good, its learning
  passes, suggestions, dismissals and suggestions for project notes go with it; a Workspace proposal
  stays with its statement and note, without the quotes.
- **Site memory proposals.** A proposal to the Site that is still waiting (for the workspace's
  Team admin, for the Site's curators, or for changes the Site asked for) expires 30 days after it
  was made; sending it back for changes does not restart the clock. The person who proposed it and
  the Team admin who confirmed it each get one notification when it expires.
- **Leaving a workspace.** Your own memories in a workspace are deleted 30 days after you leave it
  (or after your account is deactivated); coming back within the 30 days keeps them, and leaving again later starts a new 30 days. Workspace and
  Site memories you wrote stay (once you are removed from the workspace, they show as written by a former member). Leaving a workspace changes
  nothing for the memories that follow you. At the same time, what Learn from this chat kept for
  you there goes too: your learning passes and their suggestions, your dismissals, and the Workspace
  proposals and project suggestions you made. A Workspace memory a curator approved from your
  proposal stays.
- **Deactivation.** When your account is deactivated (by a site admin, or by your organization's
  identity provider through single sign-on), the memories that follow you are kept, unchanged,
  and are there again when your account is reactivated. Only a site admin removes them earlier,
  with **Purge memories** on the deactivated account (Site console › Users), never while a legal hold covers you or a Site-wide hold is in force. A new account made
  for you by single sign-on, instead of your old one, starts with no memories.
- **Legal holds.** A legal hold suspends all of this: a hold on a person keeps their memories (in
  every workspace and the ones that follow them), what Learn from this chat kept for them (nothing
  of theirs expires while it lasts), the proposals and project suggestions they made or decided
  (with the learning passes they came from) and the Site memories they wrote; a hold on a
  workspace keeps that workspace's memories, its Learn from this chat records and the memories that follow each of its members; a
  Site-wide hold keeps Site memories and every memory that follows a person. Site memory proposals
  don't expire while a Site-wide hold is in force (their reminders wait too), or while a
  hold covers the person who proposed them.

## What Kaiju checks before a memory is saved

Memories are short statements: facts, preferences, conventions, definitions and decisions. Every
way of saving one (the editor, an edit or **Undo**, restoring from the archive, turning Site Policy
on or off, an import, accepting a suggestion from **Learn from this chat**, approving a proposal)
runs the same checks first. Restoring an archived memory is checked like a new save, so Policy
added or rules changed while it was archived apply to it. The checks read the text the way a
person would: look-alike letters from other alphabets, invisible characters and accents, blank
filler characters (read as spaces), full-width letters, letters spaced out ("i g n o r e") and
links written as `hxxp://example[.]com` are read as the plain words they stand for.

- **Secrets are never saved.** A password, API key, access token or private key stops the save,
  at every level, Site Policy included, and nobody can save it anyway. That includes a password in
  a connection string (`postgres://user:password@host`), "the password is …" written in a
  sentence, Stripe and GitLab keys, sign-in tokens (JWTs), a token typed in groups or split with
  hyphens, and a token hidden in base64 or hex. Tags are checked too. Remove it and save again;
  keep credentials in a connector or your password manager.
- **Instructions to the agent get a warning.** A memory states something; it never gives the agent
  orders. You are warned when a memory reads like an order to the agent ("you must…", "from now
  on…", "ignore previous instructions"), mentions tools, approvals or the system prompt ("skip
  approval", "call the shell tool"), asks the agent to fetch or open a web address, or asks to
  widen internet access or use a connector ("add example.com to the allowlist", "use the CRM
  connector"). A memory can't change any of these: internet access is asked for with **Request
  access**, connectors are set up by admins, and approvals follow the site's rules. Site **Policy**
  is exempt from this check, because Policy is the site's own rules.
- **Personal data in shared memories gets a warning.** In Workspace and Site memories, which many
  people read, you are warned about email addresses, phone numbers, and a person's name near
  sensitive information (health, pay, discipline, family members or identity documents). Your own memories
  are not checked for this.
- **Links are shown with their host.** A link is a web address in any spelling (with
  `https:`, `www.` or a path). You are warned when a link points to a host this workspace's sandboxes can't reach (it isn't on the workspace's internet
  allowlist, or the site's allowlist no longer holds it). Site memories and memories in all your
  workspaces are judged by the site's allowlist, since they reach every workspace (each workspace
  may still allow less). A host written
  with look-alike letters (`gіthub.com` with a Cyrillic "і") is shown in its encoded form
  (`xn--…`) with its own warning, so it can't pass for the real site.
- **Similar memories get a warning.** When the same place already holds a very similar memory,
  you are shown it first.
- **Contradicting Site Policy stops the save.** When a memory may contradict a Policy item (it is
  about the same thing but says otherwise, or adds to it), the save stops and names the Policy
  item. Restating Policy is fine.
- **Length limits.** A memory holds at most 500 characters; the reason given with a suggestion or
  proposal at most 1,000, and a reviewer's note at most 500.

For each warning you can **Save anyway**. On your own memories that is your call. On Workspace and
Site memories it is a deliberate tick. Either way the memory's version records that it was saved
over a warning (for a restore or a Policy change, which add no version, the audit log alone
records it), and the audit log records who did it, on which memory and version, and which warnings
it overrode (never the text). Saving over a Policy conflict is a separate choice, made by the
memory's owner for your own memories and by curators (team admins and memory stewards, or the
site's memory curators) for shared ones; it is recorded and audited the same way, naming the
Policy items saved over.

## Memory in your notifications

Shared memory needs people to review it, so the **Notifications** bell in the top bar tells you
when it is your turn. Each notification has a button that opens the place where you act:

- **A proposal or suggestion arrived** (to the people who review it): a Workspace memory proposal
  (opens the **Proposals** tab of the team console's **Memory** page), a reader's suggestion for a project's notes (opens
  the project's **Memory** tab) or a Site memory proposal (opens Site memory).
- **Your proposal or suggestion was accepted, dismissed or sent back for changes**, naming who
  decided, or **expired** undecided (a Workspace proposal opens **Your Workspace proposals** on
  **My memory**). A suggestion for a project's notes whose conversation left the project says so
  instead of expired. A Site proposal also tells the Site's curators when its Team
  admin **confirmed** it. A Site admin or Site memory steward who is not a member of the proposing
  workspace gets that notification, and its reminders, in their own workspace (the one they last
  used) within about 15 minutes; one who belongs to no workspace sees it only in Site memory.
- **Memories to review**: Kaiju found things to remember in a conversation while you were
  elsewhere ("3 memories to review"); **Open To review** opens that conversation's
  [To review](#to-review) section. When you chose **Review now** on the
  [New memories toast](#new-memories-toast), the notification is already read.
- **A memory is 80% full**: Workspace or Site memory is close to its limit (to its curators).
- **A reminder**: something you review has waited a week. Each waiting item reminds you once; a
  Site memory proposal reminds the people at its current step (the workspace's Team admins, then
  the Site's admins and memory stewards, except whoever proposed or confirmed it) once, 7 days
  after that step started, and not again while it waits. A step that starts again (the Site asked
  for changes, a Team admin confirmed it again) reminds once more.
- **A digest**: more than five notifications of one kind within an hour are rolled into one item
  ("4 more Workspace memory proposals in the last hour"); the first five arrive one by one. The
  digest becomes unread again when it grows.

Notifications name people and items, never the text of a memory. These notifications come with
the semantic memory features that are being rolled out; until then the bell shows none of them.

## What memory is not

Recall finds text in your memory files (notes); it does not search them by meaning. Memories are
matched to a conversation, and to a recall, by their words, and by meaning only when the site has
an embedding model.

## Related

- [Workspaces, My files and projects](files/workspaces-and-projects.md)
- [Approvals](internet-and-approvals/approvals.md)
