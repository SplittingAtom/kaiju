---
title: What's new
summary: What changed in the latest Kaiju releases for members and admins, with links to the pages that explain each change. Add files or a connector's tables to a new conversation and chips under the message box now suggest what to ask about them (Hide suggestions turns them off; a Site admin and a Workspace admin each have a switch); After each update a What's new dialog, titled with the build (e.g. What's new in build 121226-0), lists the changes since you last looked, once, and the profile menu or the palette's What's new opens it again; Make a skill from this (/skill) now runs in the same conversation and opens a skill builder beside it (Overview, Files, Test, Evals, History), where the agent's edits show as a diff with Undo, your edits during its turn apply when it ends, evals run only when you click Run, and a Trigger test, Save as eval case, Improve from failures and Ask Kaiju to change this help you finish the skill; The new Memory Workbench (My memory → Workbench, and Workbench in the Team and Site consoles' Memory pages) shows which memories and notes an agent would get for a prompt and why each one is or isn't picked, and Why these memories? on an answer opens it from that message; You can now set a connector key or sign-in once for all your Workspaces (Profile → My connectors, For all Workspaces), and a Workspace admin can require a credential for the Workspace instead (Members may use their Site credential); A connector tool whose risk hints (read-only, destructive and the other MCP annotations) change upstream now waits for a site admin to approve it again, like a changed input schema; Steer now sits next to Queue in the message box during a run and the status panel no longer repeats the model; a thumb you click to rate an answer now turns solid, and a started conversation no longer shows its agent's icon below the message box; Two conversations can now share the conversation column, stacked or side by side (Open in split in a thread's menu, the Split button, the palette, or drag a thread onto the column), either can collapse to a glowing strip on the right, Mod+Alt+1 and Mod+Alt+2 move between them, and the Threads panel and the tab's title show both; A team admin can now let one app call one tool that changes something (Team console → Connectors, Allow app to call this); Switching Workspace now opens your latest conversation in that Workspace (else a new one), and a link to a conversation not in the current Workspace opens a new conversation with a short notice instead of an error; Site admins can now set tracing (collector endpoint, auth headers, capture content, on/off and Test connection) in Site console → System → Observability, without a Helm upgrade; Apps can now open links in a new tab when you click them (sites a site admin allowed open at once, others ask first); When the Threads panel button shows its red dot, the Threads panel now shows which thread and folder has the new activity, with Next new activity to open it; HTML and Markdown proposals now open their review on the Diffs tab; the column collapse buttons sit on the outer edges, and the collapsed conversation's strip shows the context gauge (click it for the Context panel); In a narrow rail the Workspace Rail hides sizes and role badges before names, and the collapsed rail has a Team console icon for team admins; The artifact column and the conversation can now collapse to slim strips (Ctrl+Shift+, and Ctrl+Shift+.), and the collapsed conversation glows green while the agent works or waits for you and red after a failure; The Agents page's Site tab now shows agents as tiles, and site admins see each gallery agent's runs, tokens, Workspaces and schedules across all Workspaces for the last 30 days; when learning from a chat finds memories, a toast above the message box offers Review now; Smart Starters suggest conversations in a new chat from what the workspace often asks and uses (a workspace admin turns them on, members can keep their conversations out); the Default look's light theme now has a light grey page behind white panels and blue icons, and Catalyst's icons are blue too; a one-colour SVG logo can now have its own colour in the light and the dark theme, and Appearance suggests Logo takes the theme colour for such a logo; the model picker now shows each model's logo, and site admins can change the logos; the Threads panel's Clean up finds your threads idle for a period you pick and moves the ones you tick to Trash in one go; the conversation's agent now shows as its icon (name on hover or focus) in the composer chip, the status line and the agent picker; An HTML page's Rendered view now has preview tools (phone, tablet and desktop widths, zoom, Reload, the page's script errors with Send to agent, and Pick an element to point the agent at part of the page); the agent can now propose a small change to a large file as a few exact edits, reviewed like any proposal; artifact versions and project commits now compare in New version, Diffs and Old version tabs, a new agent proposal builds on its pending one, and a stale proposal can be applied to the current file when the changes do not overlap; text files now keep a version for each save, committed proposal and restore, with History, Compare and Restore in the editor; a page the agent writes for you is one file it opens and revises, and a shared copy says when its file has changed; HTML files get Rendered/Raw and HTML and Markdown proposals are reviewed in New version, Diffs and Old version tabs; site admins can now delete a workspace (30 days read-only first, accounts stay active); v1.4 connects Workspaces to git organizations on GitHub, Gitea and Forgejo and turns projects into Repos; v1.3 adds memories, and turning Allow memory off now turns memories off too.
section: Getting started
order: 4
audience: member
---

What changed in the latest release, in short, with a link to the page that explains each part.

## The What's new dialog

The first time you open Kaiju after an update that changed something for you, a **What's new**
dialog lists those changes: its title names the build (for example **What's new in build
121226-0**: month, day, two-digit year, then that day's build count), with the build's date
below it, then each change as
one line with **Learn more** (the guide page that explains it), grouped by area, newest first. If
you missed several updates you see all of their changes. Kaiju remembers each change you were
shown, so each one appears once, even one that arrives in a later update. **Got it** (or Esc, or
**Learn more**) closes it, and it does not come back until the next update with something new.
Workspace and Site admins also see the changes meant for admins.

Open it again any time: **Profile** (the person icon at the top right) → **What's new**, or press
Ctrl+K (Cmd+K) and choose **What's new**; with nothing new it shows the latest changes. A new
account sees the dialog from the first update after it was made.

## Shared folders, and projects that save directly

Until now, files were either yours alone or part of one project. **Shared folders** hold what the whole
workspace uses, such as brand files or research, in one place.

- **Fill one.** Share a folder of yours with **Share with workspace…**, copy a project's files to a new
  one, or start empty with the **+** in the **Shared Folders** section of the Workspace Rail. Drag more
  files there from My Files: Kaiju asks whether to copy or move them, and what to do when a name is
  taken. Everyone can read the folder; its owners choose who can edit.
- **Use it.** Press **Shared folders** beside the message box, or attach a folder on a project's page for
  all its conversations. Owners can give a folder to every new conversation.
- **Change it together.** In a shared folder, and in every new project, **Save** makes a new version for
  everyone at once, with no checkout. If somebody was faster, you choose; **History** brings older files
  back. Files that are new or updated since your last visit are marked.
- **Let the agent help.** It reads the attached folders and asks you before it saves there, unless you
  allowed that for the folder. Deleting always asks. It can also propose an edit for you to accept.
- **Put it away.** An archived folder stays readable where it is attached, and nobody can change it.

Projects you have keep their checkouts and commits until an owner changes that, and Repos always do. See
[Shared folders](files/workspaces-and-projects.md#shared-folders),
[Save directly](files/workspaces-and-projects.md#save-directly) and
[Changes to shared files](internet-and-approvals/approvals.md#changes-to-shared-files).

## Suggestions for what you attach

Add a file from your computer, an `@` file or a table from a connector's picker to the message
box of a **new, empty conversation** and the chips under it change to **Suggested for your
attachments**: first at once from names and columns, then a moment later rewritten by the
workspace's default model from a small sample. A chip fills the message box and never sends.
**Hide suggestions** next to the heading turns them off for you (**My settings** → **Show
suggestions for my attachments** turns them back on); when you have hidden them, or the site or
workspace has switched them off, the usual starters stay. A Site admin allows them (**Site console
› Settings › Allow suggestions for attachments**) and a Workspace admin switches them for the
workspace (**Team console › Smart Starters › Suggest starters for attachments in new
conversations**); the calls are charged to the member's own budget. See
[Suggestions for your attachments](chat/smart-starters.md#suggestions-for-your-attachments).

## Build a skill with the agent, beside the chat

**Make a skill from this** (`/skill`) now runs the skill interview in the same conversation:
the request goes into its message box, you send it, and as soon as the agent knows the skill's
name and description it starts your private draft. The **skill builder** then opens by itself in
the artifact column next to the conversation (also from **Open beside chat** on the **Skill draft
saved** card or the Skills page's Workbench tab, and from **Edit beside chat** on one of your
skills), with **Overview**, **Files**, **Test**, **Evals** and **History** tabs, **Save version**
and **Open in Workbench** for the full page.

- **One draft for you and the agent.** The agent reads the draft and changes it file by file;
  each of its turns is one revision, shown at once as **Kaiju changed this draft at …** with
  **Show changes** (a red/green diff) and **Undo**. History lists every revision with who made it
  and lets you **Restore** one. An open draft updates live; edits you make while the agent works
  are saved, held and applied when its turn ends, and the agent is told which files you changed.
- **Tests and evals.** The agent can try the draft on a prompt, but an eval runs only when you
  click **Run** on its estimate card (or **Run evals** in Evals); if the draft changed since the
  estimate, you see the new one first.
- **New tools in the builder.** **Trigger test** (Overview) shows which prompts the description
  would make the agent use the skill for, with **Missed** and **False trigger** marked, after
  showing its cost. **Save as eval case** turns a Test exchange into an eval case. **Improve from
  failures** under a scorecard and **Ask Kaiju to change this** on selected text in Files put a
  request in the message box for you to send.

See [Build a skill in a conversation](agents/skills.md#build-a-skill-in-a-conversation) and, for
agents, [Skill drafts](for-agents/working-in-a-sandbox.md#skill-drafts).

## Why did the agent get this memory?

**My memory** has a third tab, **Workbench**: type a prompt, choose an agent, a project or a
budget if you like, and **Preview** shows which memories and notes the agent would get, in the
order it gets them (**Picked**), and which it would not, each with its reason (**Not picked**: no
word or meaning matched, did not fit the budget, switched off, the agent's Memory setting,
archived and others). **Details** shows how a memory scored, **Recall** what the agent's recall
would find, and **Change** fixes a memory on the spot and runs the preview again. **Why these
memories?** on an answer opens the Workbench started from the message it replied to. Team admins
and memory stewards have the Workbench on the Team console's **Memory** page, for all members or
one member (personal memories are only counted, never shown), and Site admins and Site memory
stewards on the Site console's, for one of their workspaces or the Site layers only. A preview
records nothing and changes nothing. See
[Why did the agent get (or not get) this memory?](memory.md#why-did-the-agent-get-or-not-get-this-memory),
[Workspace memories](admin/team-admin.md#workspace-memories) and
[Site admin overview](admin/site-admin.md#governance).

## One key or sign-in for all your Workspaces

**Profile → My connectors** now has a **For all Workspaces** row for each connector that needs
your own key or sign-in: set it once and every Workspace that enables the connector uses it,
unless you have a credential for that Workspace (which wins there). The **This Workspace** row
says which one applies. **Use this for all Workspaces** copies a credential you already have in a
Workspace, then asks whether to remove the copy there; nothing is copied unless you ask. A
Workspace admin can turn off **Members may use their Site credential** for a connector (Team
console → Connectors): members then need a credential for that Workspace, and **+** →
**Connectors** says "This Workspace needs its own credential for this server." See
[For all Workspaces or for this Workspace](connectors-and-apps.md#for-all-workspaces-or-for-this-workspace)
and [Team admin overview](admin/team-admin.md).

## Changed risk hints need re-approval

A connector tool whose risk hints change upstream (for example a server now says a tool is
read-only, or no longer says it is not destructive) is disabled until a site admin approves it
again, as for a changed input schema; until then Kaiju keeps using the approved hints. The review
says what changed ("Changed: risk hints"). Tools pinned before this release are not flagged by
the upgrade unless their hints changed. See
[Models and connectors](admin/site-admin.md#models-and-connectors).

## Rated answers and a quieter composer

**Steer** now sits in the message box next to **Queue** while the agent works, and the status
panel above it no longer repeats the model (the model selector below the message box shows it).
See [Send a message](chat/composer.md#send-a-message).

The thumb you click to rate an answer now turns solid, so your rating shows at a glance; click it
again to clear it. Once a conversation has started, its agent's icon no longer sits below the
message box (the icon still leads the status line while the agent works, and **Dangerous**,
**Suspended** or **Archived** still shows when it applies). See
[Rate an answer](chat/composer.md#rate-an-answer) and
[Agents](agents/agents.md#pick-an-agent-for-a-conversation).

## Two conversations at once

The conversation column can now hold two conversations, one above the other or side by side, each
with its own message box; both can run. Open the second with **Open in split** in a thread's
**⋯** menu, the **Split** button on the title line, the command palette, or by dragging a thread
onto the column. Either can collapse to a slim strip on the right that glows while its agent works,
waits for you or has failed; with both collapsed the artifact column takes the width. Keys move
between them (Mod+Alt+1 and Mod+Alt+2, with Mod+Alt+\\, Mod+Alt+X and Mod+Alt+. to open, close and
collapse), screen reader announcements name the conversation, the Threads panel marks both rows
with 1 and 2, and the tab's title names both. A collapsed conversation no longer counts as seen: a
run that ends there gets the red new-activity dot. The artifact column shows the tabs of the
conversations on screen, each conversation keeps its own, and a new conversation no longer takes
the other one's open files. See
[Two conversations at once](getting-started/layout.md#two-conversations-at-once) and
[Keyboard shortcuts](reference/keyboard-shortcuts.md#two-conversations).

## Apps can change things when a team admin allows it

An app could only read until now. A team admin can now let one app call one tool that changes
something, such as the Stop button of a runtimes app: on the team console's **Connectors** page,
tick **Allow _app_ to call this** under the tool in the **Write** column (a destructive tool asks
to confirm). Without that, the app's call is refused and nothing changes. See
[App write grants](admin/team-admin.md),
[Apps in answers](connectors-and-apps.md#apps-in-answers) and, for app builders,
[What the bridge offers](building-mcp-apps.md#what-the-bridge-offers).

## Switching Workspace opens your latest conversation there

Switching Workspace with a conversation open used to show "No thread with that id". Now the
switch opens your most recently active conversation in the Workspace you switch to (as the server
knows it, so from any tab or device), or a new conversation when you have none there; the old
Workspace's conversation never comes along. A link or address naming a conversation that is not
in the current Workspace (deleted, or in another Workspace) opens a new conversation with a short
notice instead of the error. See [The Workspace Rail](getting-started/layout.md#the-workspace-rail).

## Apps open links in a new tab

Clicking a link in an app, such as an application in a picker, now opens it in a new tab. Sites a
site admin listed under the connector's **App links** open at once; for any other site Kaiju asks
"This app wants to open _host_. Open?" first. See
[Apps in answers](connectors-and-apps.md#apps-in-answers),
[the site console](admin/site-admin.md) and, for app builders,
[What the bridge offers](building-mcp-apps.md#what-the-bridge-offers).

## Tracing in the Site console

Site admins can now set where Kaiju sends its traces in **Site console → System →
Observability**: the collector's endpoint, its auth headers (stored encrypted, never shown again),
**Capture content**, on or off, and **Test connection**. A save applies within a minute without a
restart. The endpoint must be one the installer allowed. See
[Observability](admin/site-admin.md#observability).

## Find the new activity in the Threads panel

When the **Threads panel** button shows its red dot, the panel now shows where: a thread with new
activity you have not seen has the same red dot beside its title (green while it runs, amber while
it waits for your approval, as before), and every folder holding one shows it too, in the tree and
in the narrow-window dropdown. **Next new activity** opens the next such thread. See
[Where the new activity is](chat/threads-panel.md#where-the-new-activity-is).

## Proposals open on Diffs

A proposed edit to an HTML or Markdown file now opens its review on the **Diffs** tab, in the
editor and on the conversation's card, so you can accept or reject the changes straight away;
**New version** and **Old version** are one click away. Compare in a file's History still opens
on New version. See [Review the agent's proposed edit](files/file-editor.md#review-the-agents-proposed-edit).

## Collapse buttons on the outer edges; context on the collapsed strip

**Collapse the artifact column** now sits at the right end of its tabs and **Collapse the
conversation** at the left of the conversation's title line, each on the edge it folds toward;
the keys are unchanged. The collapsed conversation's strip now shows the context gauge upright at
its bottom, with the same colours as under the message box: point at it to see the tokens in use,
click it to open the Context panel without expanding the conversation. See
[Collapsing the columns](getting-started/layout.md#collapsing-the-columns).

## Names first in a narrow rail

As you make the rail narrower, the Workspace Rail now hides file sizes and badges such as a project's
role (**owner**, **editor**, **reader**) and the **editing** mark before it shortens any name;
hover a row to read what is hidden, and screen readers still hear it. Collapsing the rail now
leaves a **Team console** icon in its strip for team admins. See
[Narrow rail](files/workspaces-and-projects.md#narrow-rail) and [The Workspace Rail](getting-started/layout.md#the-workspace-rail).

## Collapse the artifact column or the conversation

Like the rail, the artifact column and the conversation can now fold to a slim strip.
**Collapse the artifact column** (Ctrl+Shift+, or Cmd+Shift+, on a Mac) leaves a strip beside
the rail with an icon for each open tab; **Collapse the conversation** (Ctrl+Shift+. or
Cmd+Shift+.) leaves a strip on the right edge and gives the artifact column the whole width. The
collapsed conversation's strip glows steady green while the agent works, pulses green while it
waits for you (an approval, an interrupted answer, a paused queue) and flashes red, then stays
red, after a failure, always with a word saying which. Kaiju remembers your choice for wide and
medium windows on every device. See
[Collapsing the columns](getting-started/layout.md#collapsing-the-columns).

## Gallery agents as tiles

The Agents page's **Site** tab now shows each agent as a tile with its icon, description, version
in effect, status and Orbit score; click a tile to open it. Site admins also see each gallery
agent's use across all Workspaces over the last 30 days (runs, last run, tokens, how many
Workspaces use it, and active and paused schedules), as totals only, and find **Edit**,
**Compare with repository** and **Reset to repository…** in the tile's **⋯** menu. See
[The Site tab](agents/agents.md#the-site-tab).

## New memories toast

When **Learn from this chat** finds something while you are on the conversation, a toast now
appears just above the message box (**New memory discovered**, or **3 new memories discovered**)
instead of To review opening over the chat. **Review now** opens a dialog over the conversation
where you edit each suggestion and keep it **Only in this workspace**, in **All my workspaces** or
in **Workspace memories**, or discard it. The toast fades after 30 seconds; pointing at it or
focusing it holds it. See [New memories toast](memory.md#new-memories-toast).

## Smart Starters

New conversations can now show **Smart Starters** under **Suggested in this workspace**: general
starters for requests at least three members made recently, reworded by the workspace's model and
never anyone's own words, and the projects, files and connectors the workspace uses most (only
those you can open). A chip fills the message box; nothing is sent until you press Enter. They are
off until a workspace admin turns them on in **Team console › Smart Starters**, where admins also
**Refresh now**, preview, hide suggestions and pin starters of their own; site admins allow them in
**Site console › Settings**. A refresh sends a few conversation titles to the workspace's model
provider and is charged to the workspace budget. To keep your conversations out, turn off **Use my
conversations for Smart Starters** in the new **My settings** page of the profile menu. See
[Smart Starters](chat/smart-starters.md).

## A grey page and blue icons

The **Default** look's light theme now has a light grey page, as in Catalyst, behind white panels,
menus and the message box, and the icons on buttons, in menus and in the file lists are blue, the
colour of links (lighter blue in the dark theme). Hovering or opening a button turns its
icon to the text colour. The **Catalyst** style has blue icons too; the other styles look as
before. Muted text in the light theme is a little darker, so it stays easy to read on the grey.
See [Your organization's look](appearance.md#your-organizations-look).

## Logo colours for light and dark

A logo drawn in one colour on a transparent background now works in both themes more easily. When
a site admin uploads such an SVG logo, **Appearance** suggests **Logo takes the theme colour** in
one click, and warns when the logo's colour would be hard to see on the light or the dark bar
while the switch is off. With the switch on, the logo can have its own colour for the light and
for the dark theme (the theme's text colour by default); Kaiju refuses a colour that does not
stand out from that theme's bar, and the SVG favicon uses the same colours. The preview shows the
logo on the light and the dark bar side by side. See
[A one-colour logo in both themes](appearance.md#a-one-colour-logo-in-both-themes).

## Model logos in the model picker

The model pill in the composer now shows each model's logo beside its name, in the pill and in the
list it opens, which works from the keyboard as before (arrow keys, typing a name, Enter, Escape).
Kaiju picks the logo by itself from the model's family or its provider; site admins can choose
another bundled icon or upload one per provider or model on **Models and providers**, or reset it
to automatic. Team admins see the logos on their **Models** page too. See
[Pick a model](models.md#pick-a-model) and [Site admin overview](admin/site-admin.md).

## Clean up dormant threads

**Clean up** in the Threads panel finds your own threads with no message or run for 30 days, 90
days, 6 months, a year or a number of days you type, in Current, Archived or a folder. They show in
bold with a ticked checkbox and a count; untick any you want to keep, use **Show only these** to
review just them, then **Move N to Trash**. They go to Trash as with Delete, so you can restore
them for 30 days. Pinned threads are left out unless you include them, and threads with a run
going are never matched. See [Clean up dormant threads](chat/threads-panel.md#clean-up-dormant-threads).

## Agent icons in the composer

The conversation's agent now shows as its icon in a round chip instead of "Agent: _name_", and the
status line above the message box shows the icon in place of the name while the agent works.
Hover over the icon or Tab to it to see the agent's name. The agent picker shows each agent's icon
next to its name. An agent without an icon gets a default robot icon. See
[Pick an agent for a conversation](agents/agents.md#pick-an-agent-for-a-conversation).

## Preview tools for HTML pages

An HTML file's **Rendered** view now has a toolbar: **Phone** (390 pixels), **Tablet** (820) and
**Desktop** widths, **Zoom out** and **Zoom in**, and **Reload**. When the page's scripts fail, an
**Errors** badge counts them; open it to read them and choose **Send to agent** to put them in
your message. **Pick an element** lets you click part of the page to add a chip to your message
naming it (tag, text, a short selector and its line in the file), so "make this bigger" points at
the right thing. The page keeps its locked-down frame, with no network access. See
[Preview tools for HTML pages](files/file-editor.md#preview-tools-for-html-pages).

## Faster small edits to large files

The agent can now propose a small change to a large file, such as a long HTML page, by sending
only the parts it changes instead of the whole file again, so such proposals arrive sooner. Kaiju
applies those edits to the file and you review the result exactly as before, in the same tabs and
diff, with Accept, Reject and Commit all. If an edit doesn't match the file, nothing is proposed
and the agent tries again. See
[Review the agent's proposed edit](files/file-editor.md#review-the-agents-proposed-edit).

## Compare everywhere, and proposals that build on each other

The **New version**, **Diffs** and **Old version** tabs now also compare two versions of an
artifact (**Compare with previous**, or any version from **Compare with…** next to the version
arrows) and two commits of a project (tick two on the project's **History** tab and choose
**Compare**). When the agent proposes another edit to a file while its earlier proposal from the
same conversation is still waiting, the new one builds on it: its review shows the changes of both, and the
earlier card says **Replaced by a newer proposal**. A proposal whose file changed since now offers
**Apply to the current file** when the changes do not overlap, instead of only Discard. See
[Review the agent's proposed edit](files/file-editor.md#review-the-agents-proposed-edit) and
[The artifact column](getting-started/layout.md#the-canvas).

## File history

Every reviewed change to a text file now keeps a version: each save, each agent proposal you
commit and each restore, plus the content the review replaced. **History** on the editor toolbar
(or in a file's **⋯** menu) lists them newest first with what made each one, when, and the size
change. Tick two to **Compare** them in New version, Diffs and Old version tabs, or one to
**Restore** it as the newest version; nothing is ever rewritten. Site admins set how many versions
and days are kept. See [History, Compare and Restore](files/file-editor.md#history-compare-and-restore).

## Larger app templates

Connector apps (MCP App templates) may now be up to 3 MiB instead of 512 KiB, so larger apps can
be approved and shown. Site admins see a long template's source changes with unchanged lines
collapsed. A long line, such as a minified bundle, shows a window around the first character that
changed, with its position and a **Show full line** button, and long reviews show more rows on
request, so no change is out of reach. See
[Building MCP Apps for Kaiju](building-mcp-apps.md#your-template).

## One page, one file

A web page or document the agent writes for you and you will want changed is now one file in My
files: the agent opens it and changes that file, proposing each change while you have it open,
instead of also keeping an artifact copy that drifts from it. It no longer creates empty
placeholder artifacts. A shared file's download card now says which file it is a copy of and
when, and, when the file has changed since, offers **Share the current version** (with the same
approval as any share). See [Pages the agent writes for you](files/file-editor.md#pages-the-agent-writes-for-you)
and [Shared copies](files/file-editor.md#shared-copies).

## Review the agent's HTML pages

An HTML file now opens with the **Rendered/Raw** switch: Rendered is the page in its locked-down
frame, Raw is its code, which you can edit and save. When the agent proposes an edit to an HTML or
Markdown file, **Review** opens three tabs: **New version** (the proposed page), **Diffs** (accept
or reject each change) and **Old version** (the page it replaces), with **Commit all** and
**Discard all** on every tab. Before, reviewing a proposed edit to an HTML page showed only the
current page, with nothing to commit. See
[Review the agent's proposed edit](files/file-editor.md#review-the-agents-proposed-edit).

## Live run time on tool cards

A running tool card now counts its time in tenths of a second instead of only saying "Running…".
The count pauses while the call waits for your approval and carries on after **Allow**; the
duration on a finished card is how long the tool itself ran, without the approval wait, and every
tool card shows its duration in tenths (4.8 s, 1 min 12.3 s), older conversations included. See
[Working with an answer](chat/composer.md#working-with-an-answer).

## Deleting a workspace

Site admins can now delete a workspace from **Site console › Teams**. Who may do it is the Site
setting **Workspace deletion approval**: two site admins (one asks, another approves) or the Site
owner only. Once approved, the workspace is read-only for 30 days: members see a banner with the
date, can read everything and download their own data with **Export my data**, and get a notice at
the approval, 7 days and 1 day before; any site admin can cancel. Then Kaiju deletes the
workspace's contents and keeps only a record with its name and totals. Accounts stay active, the
audit log keeps its events, and the site's backups keep the data until they age out. See
[When a workspace is deleted](reference/retention-and-deletion.md#when-a-workspace-is-deleted)
and [Deleting a workspace](admin/site-admin.md#deleting-a-workspace).

## Health and usage tiles on the console homes

The Team console's home page now has a row of tiles for the last 24 hours and 7 days: runs and
failures, tokens and spend against the budget, approvals and how fast they are answered, model
provider errors and the most used skills, each linking to its detail. The Site console's home page
sums them over every workspace, ranks the top workspaces by spend and by failed runs, and shows a
system health summary. See [Team admin overview](admin/team-admin.md#health-and-usage) and
[Site admin overview](admin/site-admin.md#health-and-usage).

## Active sessions on the console homes

Team admins now see on the Team console's home page who has a sandbox awake or a run in progress,
with the agent, the state and the sandbox's CPU and memory; site admins see the totals per
workspace and the cluster's nodes on the Site console's home page. See
[Team admin overview](admin/team-admin.md#active-sessions) and
[Site admin overview](admin/site-admin.md#active-sessions).

## My memory and My schedules moved to the profile menu

**My memory** and **My schedules** are no longer icons in the top bar: open them from the
**Profile** menu at its right end, where every item now has an icon. Their addresses, `/memory`,
`/schedules` and the command palette work as before. See [The Kaiju screen](getting-started/layout.md).

## Kobe is now Kaiju

The product has a new name: the app, its emails, the sign-in page and this guide now say
**Kaiju**. A site that set its own name under **Site admin → Appearance** keeps showing that name.

After the upgrade your browser forgets its own choices once: the theme, the last Workspace and
conversation it opened, panel sizes and open tabs, and notices you closed. Set them again as you
go. You stay signed in. If you were in the middle of signing in with your organization's account
during the upgrade, start the sign-in again.

For admins with scripts or tools that call Kaiju's API: send the Workspace as `X-Kaiju-Team`.
The old `X-Kobe-Team` still works for this release only.

Skill authors: the skill manifest is now `kaiju.skill.yaml` (its `compatibility.kobe` range is
now `compatibility.kaiju`). Skills that still have `kobe.skill.yaml` keep working, with no change
needed; a skill with both files is refused. See [Skills](agents/skills.md).

The built-in connector is now **kaiju** (it was **kobe**) and the git host tools' connector is
**kaiju-git** (it was **kobe-git**), so their tools are named `mcp__kaiju__…` and
`mcp__kaiju_git__…`. The upgrade moved every rule, remembered approval, agent tool list and
connector choice, and the Kaiju switches, to the new names: nothing needs changing. An approval
that was still waiting for an answer during the upgrade ends; send the message again. The audit
log keeps the names its events were recorded with and shows today's name next to an old one. An
agent continuing a conversation from before the upgrade may try an old tool name; it is told the
new one. For scripts that call the API: the Team console's Kaiju card is
`/v1/team/connectors/kaiju` and the site settings fields are `kaijuMcpMode`,
`kaijuReadsPerMinute` and `kaijuWritesPerHour`; the old path and field names still work for this
release only.

The sandbox's own folder is now `/workspace/.kaiju/` (it was `/workspace/.kobe/`). Each sandbox
moves it the first time it starts after the upgrade, before the agent runs, in one step: the
agent's working copies of your Repos, with any work it had not pushed yet, come along unchanged,
and conversations continue where they were. If a sandbox finds both folders already there, it
moves nothing, deletes nothing and keeps both: the agent tells you in its next answer and an
admin sees it in the server's log; see
[Working with git](for-agents/working-with-git.md). Files that the sandbox moves out of a
read-only area now go to `kaiju-moved/` (earlier ones stay in `kobe-moved/`, as ordinary files).

The in-cluster embedding model is now `kaiju-local/nomic-embed-text`
(it was `kobe-local/nomic-embed-text`), and so is any model of a provider named `local`. The
upgrade changed the Site's embedding model setting and kept every memory's vector: nothing is
embedded again, search by meaning works as before and nothing needs changing. **Usage and spend**
shows calls from before the upgrade under the new name, together with the newer ones.

The sandbox's home folder is now `/home/kaiju` (it was `/home/kobe`) and its Unix users are named
`kaiju`, `kaiju-agent`, `kaiju-pi-<n>` and `kaiju-tool-<n>`, with the same user ids as before, so
files in `/workspace` keep their owners. `/home/kobe` still leads to the home folder, so paths
written before the upgrade, such as a virtual environment's or a tool's settings, keep working.

The built-in agent is now **Kaiju** (it was **Kobe**). The upgrade publishes it as a new version
under the new name and prompt, with the same agent behind it: conversations, schedules, team
defaults, links to it and copies members made of it keep working, and earlier versions stay in
its history. If a site admin had customized it, it keeps the name and instructions they gave it,
and its page in the Site console says a newer repository version is available, with **Compare**
and **Reset to repository**. Kaiju's
own catalog skills now show the publisher `kaiju` in the API and in skill provenance (it was
`kobe`); the audit log keeps the old value in events from before the upgrade and shows today's
next to it.

Kaiju's own skills have new versions that say Kaiju (1.1.0; skill-creator 1.3.0), and the skill
that answers questions about Kaiju from this guide is now **kaiju-guide** (it was **kobe-guide**).
The upgrade renamed it in place: every team keeps its install, with the same settings, and its
earlier version stays in the skill's history. Installs set to **Track within major** or
**Latest** move to the new versions by themselves; an install a team admin pinned to a version
stays on it and shows **Update available**. Agents that list `kobe-guide` get `kaiju-guide` with no
change needed; new agents should list `kaiju-guide`. The name `kaiju-guide` is now reserved for
Kaiju's skill: if your team or you made a skill with that name before the upgrade, agents that list
it now get Kaiju's guide, and your skill shows as **shadowed** until you rename it. Memory suggestions come from a new version
of the extractor prompt that only changes the product name.

Commits to a Repo from **Commit…** or an agent's `commit_project` now go to branches named
`kaiju/<member>/...` (it was `kobe/<member>/...`). Pull requests Kaiju opened before the upgrade
stay on their `kobe/` branches and keep taking your commits until they are merged or closed; you
still get only one open pull request per Repo. Agents exported to Orbit now have a `kaiju:`
section in their `metadata` (it was `kobe:`); files you downloaded earlier keep working, and a file
with both is refused. See [Git organizations](admin/git-organizations.md) and
[Agents](agents/agents.md).

For developers of MCP Apps: Kaiju's own names for apps are now `io.kaiju/item-kind` and
`kaiju/notifications/drag-*`, and `ui/initialize` names the host `kaiju`. Apps that use the old
names keep working with no change; they will stop being accepted in a later release. See
[Building MCP Apps for Kaiju](building-mcp-apps.md).

## The composer

- The model picker shows your team's default model by name, selected, instead of "Team default".
  See [Models](models.md).
- The cursor is in the message box when the page opens, on **New conversation** and when you open
  a conversation from **Threads**. The edge of the conversation glows gold while the agent waits
  for you (an approval, an interrupted answer) and red after a run fails. See
  [Writing messages](chat/composer.md#when-the-conversation-waits-for-you).
- The red dot on **+** for new messages to learn from appears only once the conversation uses more
  than 30% of its context window. See [Memory](memory.md#learn-from-this-chat).

## v1.4: git organizations

A Workspace admin can connect the Workspace to an organization on GitHub (including GitHub
Enterprise Server), Gitea or Forgejo. Agents then work with its repositories, and a project can
become a **Repo** that lives on the git host.

### For everyone

- **Git in the sandbox works with no setup** for the connected organizations: `git clone`, `fetch`
  and `push` go through Kaiju, which holds the credential. Your agent never sees it. Pushing needs
  the Contributor role. See [Working with git repositories](for-agents/working-with-git.md).
- **Agents get git host tools**: list and read repositories, branches, files, pull requests and
  issues, and create branches. Creating a repository, opening a pull request, commenting and
  creating an issue ask you first. See [Git changes](internet-and-approvals/approvals.md#git-changes).
- **Convert a project to a Repo.** On a project's **⋯** menu in the Workspace Rail, **Convert to
  repo…** (for the project's owner and Workspace admins) creates a private repository with the
  project's history. Repos show a git icon. Commits from the **Commit…** dialog become pull
  requests by default, and in a conversation on a Repo the agent gets a real git working copy.
  See [Repos](files/workspaces-and-projects.md#repos). When the conversion finishes or fails, the
  notifications bell tells you, with the reason when it failed.
- **See what your Workspace is connected to** under **Profile → My connectors**. See
  [Git organizations](connectors-and-apps.md#git-organizations).

### For admins

- **A Git page in the Team console** connects, tests, limits, replaces credentials for and
  disconnects git organizations (GitHub App, fine-grained token, or an access token for Gitea and
  Forgejo). See [Git organizations](admin/git-organizations.md). A token that expires within 14
  days is noticed once, in the bell and by email, to every Workspace admin.
- **Commits to a Repo's default branch** are off unless you turn on **Allow commits straight to the
  default branch** for the connection. Protect the default branch on the host as well.
- **Site admins** can switch git connections off for the Site and limit the hosts. See
  [Site admin](admin/site-admin.md).
- Repositories are outside Kaiju's retention and erasure:
  [Retention and deletion](reference/retention-and-deletion.md).

## v1.3: memories

Kaiju can now keep short **memories** beside your notes: facts, preferences, conventions,
definitions and decisions it gives the agent at the start of each run, so you don't repeat
yourself. Your notes work as before.

### For everyone

- **My memory has two tabs.** The memory icon in the top bar (or `/memory`) opens **My memory**
  with **Memories** and **Notes**. Add, edit, pin, archive and undo memories there. See
  [Your memories](memory.md#your-memories).
- **Learn from this chat.** Ask Kaiju to suggest memories from a conversation you started: **+** ›
  **Memory** › **Learn from this chat**, `/learn`, or **Ctrl+Shift+L** (**Cmd+Shift+L** on a Mac).
  Nothing is saved until you review each suggestion in **To review**. A dot on the **+** button
  pulses once when a conversation has something worth learning from. See
  [Learn from this chat](memory.md#learn-from-this-chat) and [To review](memory.md#to-review).
- **Preferences follow you, facts stay put.** Your preferences (tone, units, how you like answers)
  can follow you into every workspace; facts about work stay in the workspace they belong to.
- **Forget something in one click.** Ask the agent to forget something and it shows an **Open in
  Memory** link; archive the memory there, with Undo. See
  [Forget a memory](memory.md#forget-a-memory).
- **Share with your workspace and the site.** Propose a memory to your workspace, or something you
  said to the whole site with a short justification. Curators decide; a team admin confirms before
  anything goes to the site, and only the statement and your justification travel, never the
  conversation. See [Propose a memory to the Workspace](memory.md#propose-a-memory-to-the-workspace)
  and [Propose a memory to the Site](memory.md#propose-a-memory-to-the-site).
- **Checked before saving.** Kaiju refuses secrets and warns about instruction-like text, personal
  data and near-duplicates. A memory never changes what an agent may do. See
  [What Kaiju checks before a memory is saved](memory.md#what-kaiju-checks-before-a-memory-is-saved).

### For admins

- **Turning Allow memory off now turns memories off too.** **Allow memory** (site and workspace)
  is the master switch for notes **and** memories. A workspace that had it off keeps no notes, as
  before, and now gets no memories either; Site Policy still reaches its runs. To keep notes and
  switch memories off, leave Allow memory on and turn **Allow memories** off. Every new switch is
  on until you turn it off, and turning one off deletes nothing. See
  [Switches that control memory](memory.md#switches-that-control-memory).
- **Workspace memories and stewards.** Team admins and **memory stewards** curate the workspace's
  shared memories, decide proposals and see the **Quality** tab on the Team console's **Memory**
  page. See [Workspace memories](admin/team-admin.md#workspace-memories) and
  [Decide on proposals](memory.md#decide-on-proposals-team-admins-and-memory-stewards).
- **Site memories and Policy.** Site admins and Site memory stewards keep the site's memories and
  decide workspaces' proposals; **Site Policy** reaches every workspace's runs. See
  [Site admin overview](admin/site-admin.md) and
  [Decide on Site proposals](memory.md#decide-on-site-proposals-site-admins-and-site-memory-stewards).
- **Choose a learning model.** Learn from this chat needs a learning model, set by a site admin
  (Settings › Memory) or for one workspace by its team admins; until then Learn says why it can't
  run. See [The learning model](memory.md#the-learning-model).
- **Search by meaning.** With an embedding model chosen in Settings › Memory, memory search finds
  memories that mean the same as a message, not only those that share its words. See
  [Search by meaning](memory.md#search-by-meaning).
- **The site audit view shows site-safe details only.** Workspace events in the Site console's
  audit view (and in what is forwarded to your SIEM) leave out conversation, run and suggestion
  ids; the full record is in each workspace's own audit log.
- **How long things are kept.** Suggestions nobody acts on go after 14 days, waiting proposals
  after 30; nothing you still use is ever deleted. See
  [How long memories are kept](memory.md#how-long-memories-are-kept).

The people who run Kaiju find the operator notes for this release (settings, chart, migrations and
upgrade steps) in the repository's `docs/releases/v1.3.md`.
