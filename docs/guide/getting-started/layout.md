---
title: The Kaiju screen
summary: What the top bar, the Workspace Rail (its Projects, Shared Folders, My Files, app and Agent Notes sections), the conversation column and the canvas are for, how to collapse the canvas or the conversation to a slim strip (and what the collapsed conversation's green and red glow and its context gauge mean), what switching Workspace opens, what opens in the canvas (including the skill builder beside the chat), how to open two conversations at once (stacked or side by side), and how the screen changes on a phone, and what the command palette searches.
section: Getting started
order: 2
audience: member
---

Kaiju's screen has four parts: a bar along the top, the Workspace Rail on the left, the canvas in
the centre (while something is open in it) and the conversation on the right. Each column is a
floating card you can show, hide or collapse to a slim strip.
This page tells you what lives where.

## The top bar

From left to right:

- **The site name or logo.**
- **Thread search**: type to find a conversation by its title or content.
- **My area**: **Agents** and **Skills**.
- **Site console**, shown only to site admins. See [Site admin overview](../admin/site-admin.md).
- **Notifications**: scheduled runs, catalog skill and team changes, memory reviews that need
  you (see [Memory](../memory.md#memory-in-your-notifications)), Repo conversions you started (see
  [Workspaces and projects](../files/workspaces-and-projects.md#notices)), roster changes to your
  agents and proposals (see [Agents](../agents/agents.md#roster-notifications)) and, for Workspace
  admins, git tokens about to expire. Each opens where you act.
- **Docs**: opens this guide in a panel over your conversation, the way the consoles open. Pick a
  page from its contents; **Close** or Escape takes you back to the conversation as you left it.
  Each page has its own address (`/docs/<page>`), so you can share a link to it.
- **Dark theme**: switches between light and dark. See [Appearance](../appearance.md).
- **Profile** (the person icon at the right end): **Projects**, **Shared folders**, **My memory** (its **Memories**,
  **Notes** and **Workbench** tabs), **My schedules**, **My connectors**, **My approvals**, **My
  shared cases**, **Sign-in methods** (your organization's sign-ins linked to your account, with
  **Unlink**; without single sign-on the page says it is not set up on this site), **My settings**
  (your own settings in this Workspace, such as [Smart Starters](../chat/smart-starters.md), and
  whether you get [roster emails](../agents/agents.md#roster-notifications)),
  **What's new** (the release notes, see [What's new](../whats-new.md)) and **Sign out**, each with
  its icon. `/memory` and
  `/schedules` in the message box, and the command palette, open My memory and My schedules too.

## The Workspace Rail

The Workspace Rail is the left column. Its top line holds, in order:

- the **Workspace** switcher (the Workspace's name; a menu when you belong to several), followed
  by an icon for your role there: a shield for **Team admin**, a pencil for **Contributor**, a
  person for **Member**. Hover or focus the icon to read the role; screen readers hear it too;
- **New conversation**;
- **Threads panel**, which opens your conversations over the screen (see
  [The Threads panel](../chat/threads-panel.md));
- **Team console**, shown only to team admins (see [Team admin overview](../admin/team-admin.md));
- **Collapse the Workspace Rail** (Ctrl+B or Cmd+B toggles it).

Switching Workspace opens your most recently active conversation in that Workspace (the one you
last used there, in any tab or on any device; pinned ones count, archived ones do not), or a new
conversation when you have none there. A conversation never follows you into another Workspace:
a link or address naming a conversation that is not in the current Workspace (deleted, or in
another Workspace) opens a new conversation with the notice "That conversation is not in this
Workspace". Switch to its Workspace to open it.

### Sections

Below the top line the Workspace Rail is a list of sections, each with a header you click to open
or close it:

- **Projects**: the Workspace's projects, with how many there are. **Manage projects** (the gear
  in the header) opens the projects page; **New project** (the **+**) opens its form.
- **Shared Folders**: the folders the whole Workspace uses, with how many there are. Open a folder
  to see its files, and to change them if you can edit it; its **⋯** menu attaches it to the
  conversation. Files that are [new or updated](../files/workspaces-and-projects.md#new-and-updated-files)
  since you last opened it are marked. An archived folder is listed only while the conversation has it. A project's own shared folders also show inside the project. **Manage shared folders** (the gear) opens their page and **New shared folder**
  (the **+**) its form; without any folder the section shows **Share a folder**, which turns one
  of your folders into a shared one or creates an empty one. See [Shared folders](../files/workspaces-and-projects.md#shared-folders). In both
  sections the **+** shows only for team admins and contributors, who can create them.
- **My Files**: your own files. **New folder**, **Upload** and **Refresh files** are in the header.
  **New folder** opens a name field above your files and creates the folder in the folder you are
  in (Enter or **Create** creates it, Escape or **Cancel** closes the field); it is not offered in
  `uploads/` or in a project you cannot change.
- One section for each picker app a site admin placed in the Workspace Rail, in the order they
  placed them, each with its app's own icon (the connector's icon; a generic app icon when it
  has none or Kaiju cannot use it), with **Reload** and, once the app has opened, **Open full** (it opens in the
  canvas). An app runs only while its section is open: closing the section unloads it. An app
  that needs your own key shows **Add your key** under the sections instead.
- **Agent Notes**, always the last section: the notes agents keep for you and, in a project
  conversation, the project's notes (see [See your notes](../memory.md#see-your-notes)). Hidden
  when memory is switched off for you.

You can open several sections at once. Open sections share the Workspace Rail's height and each
scrolls on its own; drag the line between two open sections (or focus it and use the Up and Down
arrow keys) to give one more room, and double-click it to give those two the same height. A section
that can't get any smaller passes the move on to the next open one. On a desktop a section's header actions appear when you hover or focus the header; on a touch screen
they always show.

Which sections are open, and their heights, are remembered for you in each Workspace, on any
device you sign in on. The first time you open a Workspace, **Projects** and **My Files** are
open (and, if you last used the old Apps tab, that app too).

With the keyboard, each section header is a button: Enter or Space opens or closes it, Up and
Down move to the previous or next header, Home and End to the first and last. **Mod+Shift+F**
opens and focuses **My Files**; **Mod+Shift+X** (or **Browse apps** in the command palette) opens
and focuses the first app section, and the palette lists **Open** _app_ for each app section. See
[Connectors and apps](../connectors-and-apps.md).

Drag the Workspace Rail's right edge to make it wider or narrower (it widens a little while an app
section is open). As it narrows, the file rows keep their names: file sizes and badges such as a
project's role hide first, and names are shortened only after that; hover a row to see what is
hidden. See [Narrow rail](../files/workspaces-and-projects.md#narrow-rail).

**Collapse the Workspace Rail** leaves a strip of icons: **Expand the Workspace Rail**, your
Workspace's initials (its name and your role on hover; a menu of your Workspaces when you have
several), **New conversation**, **Show threads**, for team admins **Team console**, then one icon
per section (**Show Projects**, **Show Shared Folders**, **Show My Files**, one per app, with the app's icon, and
**Show Agent Notes**). Each section
icon expands the Workspace Rail with that section open and focused.

## The conversation column

The conversation column, on the right, is the conversation on screen; it takes all the room
beside the Workspace Rail while the canvas is closed. At the top are its title (for a conversation in
a project, "Project / name"; click the name to rename it) and the **Conversation tree** button.
The thread's other actions are in its row menu in the Threads panel, in the command palette and as
slash commands. If the
thread was forked from another one, a lineage chip above it names the original and the message it forked at, and opens the family. The
message box sits at the bottom with its toolbar: the **+** menu, the agent, the model and the
thinking level. Under it a context gauge shows how full the model's context is; click it to see
what the model was sent (see [The Context panel](../chat/context-panel.md)). See
[Writing messages](../chat/composer.md).

## Two conversations at once

The conversation column can hold two conversations, each with its own title, messages and message
box; both can run at the same time. To open a second one:

- in the Threads panel, a thread's **⋯** menu → **Open in split**;
- the **Split** button on the conversation's title line → **Open in split** (pick a conversation)
  or **New conversation in split**;
- the command palette (Ctrl+K, Cmd+K on a Mac): **Open in split**;
- drag a thread from the Threads panel onto the column: drop it on the second half to open it in
  split, on the first half to open it in place of the first conversation. While the panel still
  covers the column, drop it on **Drop here to open in split**, the band in the margin between
  the panel and the column's lower edge (its right edge when side by side).

The two sit one above the other (stacked) by default, and side by side when the window is 1,280
pixels or wider and the canvas is closed or collapsed. **Split** → **Side by side** or
**Stacked** switches; drag the line between them (or focus it and use the arrow keys, Home and End;
Enter puts it back to half and half) to resize. Kaiju remembers your choice and the line's
position on any device you sign in on, separately for wide and medium windows. **New
conversation** replaces the conversation you last worked in; **Close this pane** (the **×** on its
title line, or in the **Split** menu) closes one, and the other takes the whole column. A new
conversation in the second pane keeps its unsent message, files and chips when you close the
first. The address names both conversations (`?thread=…&thread2=…`), so a reload or a link brings
both back.

Below 820 pixels only one conversation is on screen: **Show the other conversation** on the title
line switches between them, and a run in the hidden one carries on.

Each of the two can collapse on its own: **Collapse this conversation**, at the start of its title
line, folds it to a slim strip on the right of the column, and the other takes the whole column.
The strip shows the conversation's title and glows like the collapsed conversation's strip (see
[Collapsing the columns](#collapsing-the-columns)): steady green while the agent works, pulsing
green while it waits for you, red after a failure. Click the strip (**Open this conversation**) to
bring it back; its run, draft and scroll carry on while it is collapsed. With something open in the
canvas you can collapse the second one too: the two strips then stack on the window's
right edge and the canvas takes the width. Collapsing the canvas while both are
collapsed opens the one you last worked in, and collapsing the last open conversation while the
canvas is collapsed expands the canvas, so there is always something to read.
**Collapse the conversation** (Ctrl+Shift+., Cmd+Shift+. on a Mac) collapses both at once, and
expanding it brings both back. Opening a conversation in split shows it, even from a collapsed
column. Kaiju remembers which one is collapsed with your other column choices.

From the keyboard ("Mod" is Ctrl, Cmd on a Mac): **Mod+Alt+1** and **Mod+Alt+2** put the cursor in
the first or second conversation's message box (a collapsed one opens first); **Mod+Alt+\\** opens
the command palette at the conversations to open in split; **Mod+Alt+X** closes the conversation
you last worked in; **Mod+Alt+.** collapses it, or opens it again. On a Mac, Alt is Option. See
[Keyboard shortcuts](../reference/keyboard-shortcuts.md#two-conversations).

While two conversations are open, what Kaiju announces to screen readers names the conversation,
for example "Quarterly report: Waiting for your approval." or "Quick question: The run failed.",
since the one that needs you may not be the one you are in. The Threads panel marks both
conversations' rows, with **1** or **2** for the one they are in (screen readers hear "On screen,
conversation 2 of 2"), and the browser tab's title names both, for example "Quarterly report |
Quick question". A conversation counts as seen only while you can read it: one that is collapsed
(or, below 820 pixels, the one switched away) gets the red new-activity dot when a run ends there,
as the collapsed conversation column does; opening it clears the dot.

Each conversation keeps its own open tabs in the canvas. With two conversations on
screen, the column shows both conversations' tabs together, the first conversation's first; when
one is collapsed (or, below 820 pixels, switched away) it shows only the other one's, and closing
a conversation takes its tabs out of the column. A file or artifact you open from a conversation
(its answer, its files, the badges or the stack under its title) becomes that conversation's tab only; one you
(or memory note) open from the Workspace Rail or the command palette goes to the conversation you last worked in. A
new conversation, in either place, starts with no tabs of its own, even while the other
conversation's tabs are showing. Closing a tab closes it for every conversation on screen that has
it open. The "Viewing _file_" chip, and the file sent with your message, appear only in a
conversation that has that file's tab open.

## The canvas

The centre column, between the Workspace Rail and the conversation, holds tabs for things you open: files
from the Workspace Rail, artifacts the agent made, app cards, notebooks, skill drafts and agent drafts. Each
conversation remembers its own tabs, in this browser, and the column shows those of the
conversation on screen (of both, with [two conversations at once](#two-conversations-at-once)). It
keeps up to 20 tabs per conversation. Show or hide it with **Show or hide the
canvas** or Ctrl+Shift+A (Cmd+Shift+A), and drag its right edge to make it wider or
narrower. **Collapse the canvas** (at the right end of its tabs) folds it to a slim strip on
its left edge, beside the Workspace Rail; see [Collapsing the columns](#collapsing-the-columns). Below 820
pixels wide it opens as a full-screen sheet over the conversation, with **Back
to the conversation**. Files open in the editor or a viewer there, with the tabs in one row on
top and, under them, one row of tools for the open file (icon buttons; the less-used ones move into
a **⋯** menu when the column is narrow); see [Editing files](../files/file-editor.md) and
[The file toolbar](../files/file-editor.md#the-file-toolbar).

The files the agent wrote in a conversation, and the artifacts it made, are listed under the
conversation's title: up to three as badges, and four or more as one **stack** with their number,
for example **12 files and artifacts**. Point at the stack, or click or tap it, to see the list, newest
first: each row has the name and the folder it is in (**My files**, or the name of the shared
folder or project), and the one you have in front is marked **Open**. Click a row to open it in the canvas. By
keyboard, press Enter on the stack, move with the arrow keys, Home and End, and close the list with
Esc. The stack keeps its size while the agent adds files, so the conversation does not move.

The tabs look like folder cards, each slightly behind its neighbour; the selected one sits in front,
a little higher, in bold, and joins the content below it. Each shows an icon for what it holds (a
file's type, a note, an HTML artifact, a PDF, an image, a skill or agent builder) before its name;
hover to see the full path or name. The close icon (×) shows when you point at or focus a tab, and
always on the selected one (on a touch screen, only on the selected one). A tab with unsaved
changes shows a dot in its place, and screen readers call it "unsaved"; pointing at the dot turns
it into the close icon, and closing still asks before your changes are lost. A middle-click or
Delete on the focused tab also closes it. Right-click a tab, or press and hold it on a touch
screen, for **Close**, **Close others**, **Close to the right** and, for a file, **Copy path**.
When many tabs are open they overlap more closely, down to an icon and a few letters each; beyond
that the row scrolls sideways, keeping the selected tab in view, and **… N more** lists every
open tab. With two conversations at once, each pane's canvas has its own row of tabs.

A skill draft opens as the
[skill builder](../agents/skills.md#the-skill-builder-beside-the-chat): a tab named after the
draft (a wand on the collapsed strip) where you edit, test and run evals of the skill while you
keep talking to the agent. It opens by itself when the agent starts a draft in your conversation
(after **Make a skill from this** or `/skill`), or from **Open beside chat** on the agent's
**Skill draft saved** card and on the Skills page. The agent's changes show in it at once, with a
diff and **Undo**.

An agent you build or edit opens as the
[agent builder](../agents/agents.md#the-agent-builder-beside-the-chat): a tab named after the
agent (a robot on the collapsed strip) with the same five sections as the full editor (Overview,
Instructions, Capabilities, Test, History), at the column's width. It opens by itself on the first
save after `/agent`, from **Open beside chat** or **Review in builder** on the agent's **Agent
draft** card, and from **Edit beside chat** on the Agents page or in the full editor. **Open full
editor** switches to the Agents page editor of the same draft. Below 820 pixels wide it is a
full-screen sheet with **Back to chat** at the top, which counts the changes Kaiju made while you
were back in the conversation; the sections are tabs you move between with the arrow keys, Home
and End, and focus starts on the agent's name.

Files and artifacts are for different things. A page or document you will want changed, such as an
HTML itinerary or a Markdown report, is one file in My files: the agent opens it here and changes
that file (it proposes the change for you to review while the file is open), and never keeps a
second copy as an artifact. Artifacts are for one-off output that is not revised, such as a chart,
a diagram or a table. An artifact keeps every version the agent made: step through them with the
version arrows, and choose **Compare with previous** (or a version in **Compare with…**) to see
two versions in **New version**, **Diffs** and **Old version** tabs (HTML and SVG in the same
locked-down frame, Markdown rendered; other kinds show the Diffs alone); **Close Compare** goes
back. A file the agent **shares** is a download card in the conversation: a copy
of the file as it was then, which says when the file has changed since; see
[Shared copies](../files/file-editor.md#shared-copies).

## Collapsing the columns

While something is open in the canvas, either column can fold to a slim strip so the
other gets the room:

- **Collapse the canvas**, at the right end of its tabs, or Ctrl+Shift+, (Cmd+Shift+, on a
  Mac). The column becomes a strip on its left edge, beside the Workspace Rail, with **Expand the
  canvas** at the top and an icon for each open tab below it (point at one to see its name).
  Choosing a tab's icon expands the column on that tab; so does opening a file or an artifact.
- **Collapse the conversation**, at the left of the conversation's title line, or
  Ctrl+Shift+. (Cmd+Shift+.). The conversation becomes a strip on the right edge of the window and
  the canvas takes all the width beside the Workspace Rail, or the whole width when the Workspace Rail is
  collapsed too. Click the strip, or press the same keys, to expand it again. Your draft and the
  running answer carry on while it is collapsed.

On a US keyboard the keys are the ones with < and >: left for the canvas, right for the
conversation. The same keys, and the command palette, expand the column again. Only one column is
collapsed at a time: collapsing one expands the other. The conversation can't be collapsed while
the canvas is closed or hidden, since nothing else would be left to read; if the artifact
column closes while the conversation is collapsed, the conversation comes back. With two
conversations in the column, each also collapses on its own; see
[Two conversations at once](#two-conversations-at-once).

While the conversation is collapsed, its strip shows what the agent is doing, with an icon and a
word as well as a glow:

- **Running**: a steady green glow while the agent works.
- **Approval**, **Interrupted** or **Queue paused**: a pulsing green glow while the agent waits
  for you: an approval to decide, an interrupted answer to **Retry from last entry** or **Continue without retry**, or a paused
  queue. Screen readers hear the same, for example "Conversation collapsed: waiting for your
  approval".
- **Failed**: a red glow that flashes for three seconds (twice a second) and then stays red until
  you open the conversation and send your next message or close the "The run failed" notice.

At the bottom of the strip, the conversation's context gauge stands upright: it fills from the
bottom with the same colours as the gauge under the message box (green, amber from 65%, red from
85%) and follows the agent's answer as it runs. Point at it, or move the keyboard focus to it, to
see how many tokens are in use, for example "142k of 200k tokens (71%) · Kimi K2.7 Code"; click
it (or press Enter) to open [the Context panel](../chat/context-panel.md) while the conversation
stays collapsed. When the model has no context window set, the strip shows the token count
instead, written down the strip.

With reduced motion turned on in your system settings the glows don't pulse or flash; with
high-contrast (forced colours) mode the strip keeps a plain border. Kaiju remembers what you
collapsed on any device you sign in on, separately for wide windows (1100 pixels and more) and
medium ones (820 to 1100 pixels). Below 820 pixels nothing collapses: the canvas is a
sheet over the conversation there.

## Notifications

Short confirmations and background events show as notifications (toasts): **Copied**, a thread
moved to Trash, a deleted note, what **Learn from this chat** found, a keyboard shortcut that
can't run right now. They appear at the bottom centre of the conversation column, just above the
message box, never over the canvas or the rail; on a phone they appear at the top of the screen,
clear of the keyboard. Each has a small icon and coloured edge for its kind (done, information,
warning, error).

- A confirmation goes after about 4 seconds, one with a button (**Undo**, **Review now**) after 8
  seconds, and an error stays until you close it. **Undo** is offered where the change can be
  undone anyway (a thread moved to Trash, a deleted note).
- Pointing at a notification or moving the keyboard focus into it holds it; it then gets its full
  time again. **Alt+T** moves the focus to the notifications, Tab moves between their buttons,
  **Escape** closes the one you are in and puts the focus back where it was, and **Close** closes
  it too.
- At most three show at a time, stacked; point at the stack to spread it out. A newer notification
  of the same kind replaces the older one instead of piling up.
- Screen readers announce each notification once, politely. They list them as the **Toasts**
  region, apart from the **Notifications** panel the bell opens.

Messages about the conversation itself (a failed run, tools left out, an approval) and a form's
own errors and confirmations stay where they happen.

## On a phone

Below 768 pixels wide the Workspace Rail becomes a drawer. The bar shows a button with the
Workspace's name (**Show the Workspace Rail**) that opens it, and a **Menu** button for the rest of
the bar. Close the drawer with **Close the Workspace Rail**. In the drawer the same sections are
listed, but only one is open at a time: opening one closes the others, and the open one fills the
drawer. Wide-only features, such as the lines between threads and
files in the Threads panel, are not shown on narrow screens; their lists still work.

## Getting around by keyboard

Press Ctrl+K (Cmd+K) to search actions, threads, files and your memory notes (by path; a note
opens as a tab in the canvas), or **?** to see every shortcut. See
[Keyboard shortcuts](../reference/keyboard-shortcuts.md).
